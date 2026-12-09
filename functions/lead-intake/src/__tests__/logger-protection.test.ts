import assert from 'node:assert/strict';
import test from 'node:test';

import { _private } from '../handler';

import type { HandlerDependencies, HttpEvent, LeadStore, LoggerLike } from '../types';

// #144, docs/backend-architecture.md rule 6: telemetry never changes the
// client response, and a lost primary failure record leaves one fixed line.
const LEAD_ID = '1cc32f4f-8f06-4dc8-915f-92955c829523';
const NOW = new Date('2026-08-08T12:00:00.000Z');
const FALLBACK_EVENT = 'lead_intake_log_write_failed';
const TIMER_EVENT_TYPE = 'yandex.cloud.events.serverless.triggers.TimerMessage';

type Outcome =
  | 'sent'
  | 'pending'
  | 'delivery_error'
  | 'storage_error'
  | 'rate_limited'
  | 'rate_limiter_down'
  | 'blocked'
  | 'timer';
type LoggerFailure = 'healthy' | 'factory_throws' | 'every_write_throws' | 'error_write_throws' | 'info_write_throws';

const OUTCOMES: Outcome[] = [
  'sent',
  'pending',
  'delivery_error',
  'storage_error',
  'rate_limited',
  'rate_limiter_down',
  'blocked',
  'timer',
];
const FAILURES: LoggerFailure[] = ['factory_throws', 'every_write_throws', 'error_write_throws', 'info_write_throws'];

function postEvent(headers: Record<string, string> = {}): HttpEvent {
  return {
    httpMethod: 'POST',
    headers: { origin: 'https://zvenfit.ru', 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      submission_id: LEAD_ID,
      name: 'Анна',
      phone: '+7 (999) 111-22-33',
      service: 'Telegram',
      telegram_username: '@anna',
    }),
    requestContext: { identity: { sourceIp: '203.0.113.10' } },
  } as HttpEvent;
}

function eventFor(outcome: Outcome): HttpEvent {
  if (outcome === 'timer') {
    return { messages: [{ event_metadata: { event_type: TIMER_EVENT_TYPE } }] } as HttpEvent;
  }

  return outcome === 'blocked' ? postEvent({ 'content-type': 'text/plain' }) : postEvent();
}

function loggerFactory(failure: LoggerFailure, records: string[]): HandlerDependencies['loggerFactory'] {
  return () => {
    if (failure === 'factory_throws') {
      throw new Error('logger factory failed');
    }
    const write =
      (level: string, throws: boolean) =>
      (fields: Record<string, unknown>): void => {
        if (throws) {
          throw new Error('stdout write failed');
        }
        records.push(`${level}:${String(fields.event)}`);
      };

    return {
      error: write('error', failure === 'every_write_throws' || failure === 'error_write_throws'),
      info: write('info', failure === 'every_write_throws' || failure === 'info_write_throws'),
      warn: write('warn', failure === 'every_write_throws'),
    } satisfies LoggerLike;
  };
}

function dependencies(
  outcome: Outcome,
  failure: LoggerFailure,
  records: string[],
  fallbacks: string[],
  fallback?: (event: string) => void,
): HandlerDependencies {
  // Adapters log through the logger they are given, as observeYdbOperation does.
  const operationLog = (logger?: LoggerLike) =>
    logger?.info?.({ event: 'ydb_operation_completed' }, 'ydb_operation_completed');
  const store = {
    async saveLead(_lead: unknown, options?: { logger?: LoggerLike }) {
      operationLog(options?.logger);
      if (outcome === 'storage_error') {
        throw new Error('ydb unavailable');
      }

      return { created: true, telegramStatus: 'pending' as const };
    },
    async claimForTelegram(args: { logger?: LoggerLike }) {
      operationLog(args.logger);
      if (outcome === 'delivery_error') {
        // The lead is saved; the immediate attempt fails (telegram_delivery_immediate_error, 202).
        throw new Error('claim failed');
      }

      return outcome === 'sent' || outcome === 'timer'
        ? {
            leadId: LEAD_ID,
            createdAt: NOW,
            name: 'Анна',
            phone: '+7 (999) 111-22-33',
            contactMethod: 'Telegram',
            telegramUsername: '@anna',
            utm: {},
            telegramAttempts: 1,
            deliveryToken: 'token',
          }
        : null;
    },
    async markTelegramDelivered() {},
    async markTelegramFailed() {},
    async listTelegramCandidates(args: { logger?: LoggerLike }) {
      operationLog(args.logger);

      return outcome === 'timer' ? [LEAD_ID] : [];
    },
    async getTelegramQueueHealth() {
      return { pendingCount: 0, oldestPendingAgeSeconds: 0 };
    },
  } as unknown as LeadStore;

  return {
    loggerFactory: loggerFactory(failure, records),
    logFailureFallback: fallback ?? (event => fallbacks.push(event)),
    maxAttempts: () => 12,
    // Metrics log through the logger they are given, also while flushing.
    metricsFactory: (_context, logger) => ({
      recordGauge() {},
      async flush() {
        logger.info?.({ event: 'monium_metrics_export_completed' }, 'monium_metrics_export_completed');
      },
    }),
    notificationSender: async () => {},
    now: () => NOW,
    rateLimiter: async ({ logger }) => {
      operationLog(logger);
      if (outcome === 'rate_limiter_down') {
        throw new Error('rate limiter unavailable');
      }

      return outcome !== 'rate_limited';
    },
    retryBatchSize: () => 5,
    store,
    uuid: () => '927c6260-678d-42d1-9293-a0ed5061c184',
  };
}

async function run(outcome: Outcome, failure: LoggerFailure, fallback?: (event: string) => void) {
  const records: string[] = [];
  const fallbacks: string[] = [];
  const handler = _private.createHandler(dependencies(outcome, failure, records, fallbacks, fallback));
  const result = await handler(eventFor(outcome));

  return { result, records, fallbacks };
}

const EXPECTED_STATUS: Record<Exclude<Outcome, 'timer'>, number> = {
  sent: 200,
  pending: 202,
  delivery_error: 202,
  storage_error: 503,
  rate_limited: 429,
  rate_limiter_down: 202,
  blocked: 415,
};

test('healthy logger: the expected responses, and no fallback line even for the 503', async () => {
  for (const outcome of OUTCOMES) {
    const { result, records, fallbacks } = await run(outcome, 'healthy');

    if (outcome !== 'timer') {
      assert.equal((result as { statusCode: number }).statusCode, EXPECTED_STATUS[outcome], outcome);
    }
    assert.deepEqual(fallbacks, [], outcome);
    if (outcome === 'storage_error') {
      assert.ok(records.includes('error:lead_storage_error'));
    }
  }
});

for (const failure of FAILURES) {
  for (const outcome of OUTCOMES) {
    test(`${failure}: ${outcome} keeps status, body and headers of the healthy run`, async () => {
      const baseline = await run(outcome, 'healthy');
      const { result, fallbacks } = await run(outcome, failure);

      assert.deepEqual(result, baseline.result);
      // Exactly one fallback line, and only when the primary failure record was lost:
      // earlier failed writes do not count once lead_storage_error itself is written.
      const lost = outcome === 'storage_error' && failure !== 'info_write_throws';
      assert.deepEqual(fallbacks, lost ? [FALLBACK_EVENT] : []);
    });
  }
}

test('a saved lead stays accepted when only the info record cannot be written', async () => {
  const records: string[] = [];
  const fallbacks: string[] = [];
  const deps = dependencies('pending', 'healthy', records, fallbacks);
  deps.loggerFactory = () => ({
    error(fields) {
      records.push(`error:${String(fields.event)}`);
    },
    info() {
      throw new Error('stdout write failed');
    },
  });
  const result = await _private.createHandler(deps)(eventFor('pending'));

  assert.equal((result as { statusCode: number }).statusCode, 202);
  assert.deepEqual(records, []);
  assert.deepEqual(fallbacks, []);
});

for (const failure of ['healthy', ...FAILURES] as LoggerFailure[]) {
  test(`${failure}: a failing fallback output keeps the 503 response`, async () => {
    const baseline = await run('storage_error', 'healthy');
    let attempts = 0;
    const { result } = await run('storage_error', failure, () => {
      attempts += 1;
      throw new Error('stderr write failed');
    });

    assert.deepEqual(result, baseline.result);
    // One attempt, no retry, and none when the primary record was written.
    assert.equal(attempts, failure === 'healthy' || failure === 'info_write_throws' ? 0 : 1);
  });
}
