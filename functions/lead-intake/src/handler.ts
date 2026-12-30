import { allowedOrigins, corsHeaders, isAllowedOrigin, isJsonContentType, jsonResponse, readBody } from './http';
import { createLead, hasHoneypotValue, validateLead } from './lead-payload';
import { deliverLead, logDeliveryFailure } from './notification/delivery';
import { runRetryWorker, type RetryWorkerResult } from './notification/worker';

import type { FunctionContext, HandlerDependencies, HttpEvent, HttpResponse, JsonObject, LoggerLike } from './types';

const LOG_WRITE_FAILED_EVENT = 'lead_intake_log_write_failed';
const TIMER_EVENT_TYPE = 'yandex.cloud.events.serverless.triggers.TimerMessage';
const MAX_REQUEST_BODY_BYTES = 16 * 1024;

function isTimerEvent(event: HttpEvent): boolean {
  return Array.isArray(event.messages)
    ? event.messages.some(message => message.event_metadata?.event_type === TIMER_EVENT_TYPE)
    : false;
}

type HandlerResult = HttpResponse | RetryWorkerResult;
type CloudHandler = (event: HttpEvent, context?: FunctionContext) => Promise<HandlerResult>;

function requestBodyBytes(event: HttpEvent): number {
  if (!event.body) {
    return 0;
  }

  return event.isBase64Encoded ? Buffer.from(event.body, 'base64').byteLength : Buffer.byteLength(event.body, 'utf8');
}

// Telemetry must never change the client response (#144, docs/backend-architecture.md
// rule 6). The logger is created inside this guard; every write that throws is
// dropped and counted, so a broken logger cannot turn a saved lead into a 503
// or fail the retry worker, the rate limiter or the metrics flush.
interface GuardedLogger extends LoggerLike {
  readonly created: boolean;
  readonly failedWrites: number;
}

function guardLogger(dependencies: HandlerDependencies, context?: FunctionContext): GuardedLogger {
  let base: LoggerLike | null = null;
  try {
    base = dependencies.loggerFactory(context);
  } catch {
    base = null;
  }
  let failedWrites = 0;
  const write =
    (method: 'error' | 'info' | 'warn') =>
    (fields: JsonObject, message?: string): void => {
      try {
        base?.[method]?.(fields, message);
      } catch {
        failedWrites += 1;
      }
    };

  return {
    created: base !== null,
    get failedWrites() {
      return failedWrites;
    },
    error: write('error'),
    // Optional methods stay absent when the logger lacks them, as callers check them.
    ...(base === null || base.info ? { info: write('info') } : {}),
    ...(base === null || base.warn ? { warn: write('warn') } : {}),
  };
}

// Path for the failure response (503). When the primary record is lost — the
// logger could not be created or threw while writing — one fixed diagnostic
// event without request data goes to the fallback output. A successful or
// normally recorded call writes nothing extra.
function recordStorageFailure(
  dependencies: HandlerDependencies,
  logger: GuardedLogger,
  leadId: string,
  error: unknown,
): void {
  const failedBefore = logger.failedWrites;
  let recorded = logger.created;
  try {
    logDeliveryFailure(logger, 'lead_storage_error', leadId, error, {
      attempts: 0,
      fallbackCode: 'storage_error',
      retriable: true,
    });
  } catch {
    recorded = false;
  }
  if (recorded && logger.failedWrites === failedBefore) {
    return;
  }
  try {
    dependencies.logFailureFallback(LOG_WRITE_FAILED_EVENT);
  } catch {
    // The failure is already reflected in the HTTP status.
  }
}

const RATE_LIMIT_REASON = 'rate_limit';

function logBlockedSubmission(logger: LoggerLike, reason: string): void {
  const event = 'lead_submission_blocked';
  // Monium keeps stream_name as meta.stream_name: the rate-limit counter will select by it on its new source (#124).
  const stream = reason === RATE_LIMIT_REASON ? { stream_name: RATE_LIMIT_REASON } : {};
  logger.warn?.({ event, ...stream, reason }, event);
}

async function persistLead(
  body: JsonObject,
  dependencies: HandlerDependencies,
  logger: GuardedLogger,
  headers: Record<string, string>,
  sourceIp: string,
): Promise<HttpResponse> {
  const lead = createLead(body, dependencies);
  const validationError = validateLead(lead);

  if (validationError) {
    return jsonResponse(400, { ok: false, error: validationError }, headers);
  }

  if (sourceIp) {
    try {
      const allowed = await dependencies.rateLimiter({ sourceIp, now: dependencies.now(), logger });
      if (!allowed) {
        logBlockedSubmission(logger, RATE_LIMIT_REASON);

        return jsonResponse(429, { ok: false, error: 'rate_limit_exceeded' }, headers);
      }
    } catch {
      const event = 'lead_rate_limit_error';
      logger.error({ event, error_code: 'rate_limit_unavailable' }, event);
    }
  }

  try {
    const saved = await dependencies.store.saveLead(lead, { logger });
    if (saved.created) {
      const event = 'lead_persisted';
      logger.info?.({ event }, event);
    }
    let notificationStatus = saved.telegramStatus;
    if (saved.created && notificationStatus === 'pending') {
      try {
        const outcome = await deliverLead(lead.leadId, dependencies, logger, {
          signal: AbortSignal.timeout(8_000),
        });
        if (outcome !== 'skipped') {
          notificationStatus = outcome;
        }
      } catch (error) {
        // The lead is durable even if claiming, sending or recording delivery fails.
        logDeliveryFailure(logger, 'telegram_delivery_immediate_error', lead.leadId, error, {
          attempts: 0,
          fallbackCode: 'immediate_delivery_error',
          retriable: true,
        });
      }
    }
    if (notificationStatus === 'sent') {
      return jsonResponse(200, { ok: true, lead_id: lead.leadId, notification: 'sent' }, headers);
    }

    return jsonResponse(202, { ok: true, lead_id: lead.leadId, notification: notificationStatus }, headers);
  } catch (error) {
    recordStorageFailure(dependencies, logger, lead.leadId, error);

    return jsonResponse(503, { ok: false, error: 'storage_unavailable' }, headers);
  }
}

export function createHandler(dependencies: HandlerDependencies): CloudHandler {
  return async (event, context) => {
    const logger = guardLogger(dependencies, context);
    const metrics = dependencies.metricsFactory(context, logger);

    try {
      if (isTimerEvent(event)) {
        return await runRetryWorker(dependencies, logger, metrics);
      }

      const origins = allowedOrigins();
      const requestOrigin = event.headers?.Origin || event.headers?.origin || '';
      const headers = corsHeaders(requestOrigin, origins);
      const method = (event.httpMethod || 'GET').toUpperCase();

      if (method === 'OPTIONS') {
        if (!isAllowedOrigin(requestOrigin, origins)) {
          return jsonResponse(403, { ok: false, error: 'origin_not_allowed' }, headers);
        }

        return { statusCode: 204, headers, body: '' };
      }
      if (method !== 'POST') {
        return jsonResponse(405, { ok: false, error: 'method_not_allowed' }, headers);
      }
      if (!isAllowedOrigin(requestOrigin, origins)) {
        logBlockedSubmission(logger, 'origin_not_allowed');

        return jsonResponse(403, { ok: false, error: 'origin_not_allowed' }, headers);
      }
      const contentType = event.headers?.['Content-Type'] || event.headers?.['content-type'] || '';
      if (!isJsonContentType(contentType)) {
        logBlockedSubmission(logger, 'unsupported_media_type');

        return jsonResponse(415, { ok: false, error: 'unsupported_media_type' }, headers);
      }
      if (requestBodyBytes(event) > MAX_REQUEST_BODY_BYTES) {
        logBlockedSubmission(logger, 'payload_too_large');

        return jsonResponse(413, { ok: false, error: 'payload_too_large' }, headers);
      }

      let body: JsonObject;
      try {
        body = readBody(event);
      } catch {
        return jsonResponse(400, { ok: false, error: 'invalid_json' }, headers);
      }
      if (hasHoneypotValue(body)) {
        logBlockedSubmission(logger, 'honeypot');

        return jsonResponse(200, { ok: true }, headers);
      }

      const sourceIp = event.requestContext?.identity?.sourceIp?.trim() || '';

      const response = await persistLead(body, dependencies, logger, headers, sourceIp);

      return response;
    } finally {
      await metrics.flush();
    }
  };
}

export const _private = { createHandler, isTimerEvent, requestBodyBytes };
