import type { ScheduleFailurePolicy } from '../types';

// Production event names are shared with the isolated stand build, so the stand
// exercises exactly the records the production log metric selects.
export const PRODUCTION_FAILURE_POLICY: ScheduleFailurePolicy = {
  logWriteFailedEvent: 'fitbase_schedule_log_write_failed',
  misconfiguredEvent: 'fitbase_schedule_misconfigured',
  unavailableError: 'fitbase_unreachable',
  unavailableEvent: 'fitbase_schedule_error',
};
