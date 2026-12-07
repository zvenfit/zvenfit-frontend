import { allowedOrigins, corsHeaders, jsonResponse, resolveDateRange } from './http';
import { logScheduleFailure } from './observability/logger';

import type {
  FunctionContext,
  HandlerDependencies,
  HttpEvent,
  HttpResponse,
  LoggerLike,
  ScheduleProvider,
} from './types';

type CloudHandler = (event: HttpEvent, context?: FunctionContext) => Promise<HttpResponse>;

// Telemetry must never change the client response (#122): a logger that cannot
// be created or cannot write is dropped, and the response stays 200/500/502
// with CORS headers.
function createLoggerSafely(dependencies: HandlerDependencies, context?: FunctionContext): LoggerLike | null {
  try {
    return dependencies.loggerFactory(context);
  } catch {
    return null;
  }
}

// Common path for every failure response (500 and 502). When the primary
// record is lost — the logger could not be created or threw while writing —
// one fixed diagnostic event without request data goes to the fallback
// output (#141). A successful or normally recorded call writes nothing extra.
function recordFailure(
  dependencies: HandlerDependencies,
  logger: LoggerLike | null,
  event: string,
  error: unknown,
  retriable: boolean,
): void {
  if (logger) {
    try {
      logScheduleFailure(logger, event, error, retriable);

      return;
    } catch {
      // Fall through to the fallback output.
    }
  }
  try {
    dependencies.logFailureFallback(dependencies.failurePolicy.logWriteFailedEvent);
  } catch {
    // The failure is already reflected in the HTTP status.
  }
}

export function createHandler(dependencies: HandlerDependencies): CloudHandler {
  return async (event, context) => {
    const logger = createLoggerSafely(dependencies, context);
    const origins = allowedOrigins();
    const headers = corsHeaders(event.headers?.Origin || event.headers?.origin || '', origins);
    const method = (event.httpMethod || 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      return { statusCode: 204, headers, body: '' };
    }
    if (method !== 'GET') {
      return jsonResponse(405, { ok: false, error: 'method_not_allowed' }, headers, false);
    }

    const range = resolveDateRange(event.queryStringParameters || {});
    if (range.error) {
      return jsonResponse(400, { ok: false, error: range.error }, headers, false);
    }

    let provider: ScheduleProvider;
    try {
      provider = dependencies.providerFactory();
    } catch (error) {
      recordFailure(dependencies, logger, dependencies.failurePolicy.misconfiguredEvent, error, false);

      return jsonResponse(500, { ok: false, error: 'server_misconfigured' }, headers, false);
    }

    try {
      const items = await provider.getSchedule(range.from, range.to);

      return jsonResponse(200, { ok: true, from: range.from, to: range.to, count: items.length, items }, headers);
    } catch (error) {
      recordFailure(dependencies, logger, dependencies.failurePolicy.unavailableEvent, error, true);

      return jsonResponse(502, { ok: false, error: dependencies.failurePolicy.unavailableError }, headers, false);
    }
  };
}

export const _private = { createHandler };
