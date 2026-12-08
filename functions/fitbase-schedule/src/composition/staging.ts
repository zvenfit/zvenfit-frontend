import { createSyntheticScheduleProvider } from '../adapters/synthetic/schedule-provider';
import { createHandler } from '../handler';
import { createInvocationLogger, writeLogFailureToStderr } from '../observability/logger';

export const handler = createHandler({
  failurePolicy: {
    logWriteFailedEvent: 'staging_schedule_log_write_failed',
    misconfiguredEvent: 'staging_schedule_misconfigured',
    unavailableError: 'schedule_unavailable',
    unavailableEvent: 'staging_schedule_error',
  },
  loggerFactory: createInvocationLogger,
  logFailureFallback: writeLogFailureToStderr,
  providerFactory: createSyntheticScheduleProvider,
});
