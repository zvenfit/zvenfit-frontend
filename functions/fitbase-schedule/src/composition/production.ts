import { createFitbaseProvider } from '../adapters/fitbase/provider';
import { createHandler } from '../handler';
import { PRODUCTION_FAILURE_POLICY } from './production-failure-policy';
import { createInvocationLogger } from '../observability/logger';

export const handler = createHandler({
  failurePolicy: PRODUCTION_FAILURE_POLICY,
  loggerFactory: createInvocationLogger,
  providerFactory: () => createFitbaseProvider(process.env),
});
