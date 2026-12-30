import { randomUUID } from 'node:crypto';

import {
  createEmptyLeadStore,
  createLastAttemptStore,
  createUnavailableLeadStore,
  createUnreadableQueueStore,
  rejectNotification,
} from '../adapters/fault/lead-faults';
import { discardNotification } from '../adapters/notification/discard-sink';
import { createHandler } from '../handler';
import { createInvocationLogger, writeLogFailureToStderr } from '../observability/logger';

import type { ClaimedLead, FunctionContext, HandlerDependencies, HttpEvent, HttpResponse } from '../types';

// Equal to the production default, checked in stand.test.ts.
export const STAND_MAX_ATTEMPTS = 12;

const TIMER_EVENT: HttpEvent = {
  messages: [{ event_metadata: { event_type: 'yandex.cloud.events.serverless.triggers.TimerMessage' } }],
};

// Fixed synthetic values: the caller's request is never read, so no personal
// data can reach the stand.
const SYNTHETIC_CONTACT = { name: 'Стенд', phone: '+7 (900) 000-00-00' };

function formEvent(): HttpEvent {
  return {
    httpMethod: 'POST',
    headers: { origin: 'https://zvenfit.ru', 'content-type': 'application/json' },
    body: JSON.stringify({ ...SYNTHETIC_CONTACT, submission_id: randomUUID(), service: 'Позвонить' }),
  };
}

function lastAttemptLead(): ClaimedLead {
  return {
    ...SYNTHETIC_CONTACT,
    leadId: randomUUID(),
    createdAt: new Date(),
    contactMethod: 'Позвонить',
    telegramUsername: '',
    utm: {},
    telegramAttempts: STAND_MAX_ATTEMPTS,
  };
}

type StandHandler = (event: unknown, context?: FunctionContext) => Promise<HttpResponse>;

// The stand reuses the production handler, worker and event names (#124). It has
// no YDB, Telegram or OTLP client. Each entrypoint fixes the outcome, so no
// runtime flag selects it.
function createStandHandler(
  source: () => HttpEvent,
  store: () => HandlerDependencies['store'],
  notificationSender: HandlerDependencies['notificationSender'] = discardNotification,
): StandHandler {
  return async (_event, context) => {
    const handler = createHandler({
      loggerFactory: createInvocationLogger,
      logFailureFallback: writeLogFailureToStderr,
      maxAttempts: () => STAND_MAX_ATTEMPTS,
      metricsFactory: () => ({ recordGauge() {}, async flush() {} }),
      notificationSender,
      now: () => new Date(),
      rateLimiter: async () => true,
      retryBatchSize: () => 1,
      store: store(),
      uuid: randomUUID,
    });
    const result = await handler(source(), context);

    // The worker answers the timer with a plain summary; an HTTPS caller needs a status.
    return 'statusCode' in result
      ? (result as HttpResponse)
      : { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result) };
  };
}

export const createStorageStand = (): StandHandler => createStandHandler(formEvent, createUnavailableLeadStore);
export const createDeferredStand = (): StandHandler =>
  createStandHandler(() => TIMER_EVENT, createUnreadableQueueStore);
export const createHealthyStand = (): StandHandler => createStandHandler(() => TIMER_EVENT, createEmptyLeadStore);
export const createTelegramStand = (): StandHandler =>
  createStandHandler(
    () => TIMER_EVENT,
    () => createLastAttemptStore(lastAttemptLead()),
    rejectNotification,
  );
