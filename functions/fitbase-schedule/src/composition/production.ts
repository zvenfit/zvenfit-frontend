import { createFitbaseProvider } from '../adapters/fitbase/provider';
import { createHandler } from '../handler';
import { PRODUCTION_FAILURE_POLICY } from './production-failure-policy';
import { createInvocationLogger, writeLogFailureToStderr } from '../observability/logger';

export const handler = createHandler({
  failurePolicy: PRODUCTION_FAILURE_POLICY,
  loggerFactory: createInvocationLogger,
  logFailureFallback: writeLogFailureToStderr,
  providerFactory: () => createFitbaseProvider(process.env),
});
