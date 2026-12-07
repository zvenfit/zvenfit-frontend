import { createHandler } from '../handler';
import { PRODUCTION_FAILURE_POLICY } from './production-failure-policy';
import { createInvocationLogger, writeLogFailureToStderr } from '../observability/logger';

import type { ScheduleProviderFactory } from '../types';

// The stand reuses production event names; each entrypoint fixes the provider,
// so no runtime flag selects the behaviour.
export function createStandHandler(providerFactory: ScheduleProviderFactory) {
  return createHandler({
    failurePolicy: PRODUCTION_FAILURE_POLICY,
    loggerFactory: createInvocationLogger,
    logFailureFallback: writeLogFailureToStderr,
    providerFactory,
  });
}
