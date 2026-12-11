import { destination, pino, stdTimeFunctions, type DestinationStream, type Logger } from 'pino';

import type { FunctionContext } from './types';

export function createLogger(output?: DestinationStream): Logger {
  return pino(
    {
      base: {
        application: 'zvenfit-frontend',
        environment: process.env.NODE_ENV || 'production',
        service: 'zvenfit-site-traffic',
      },
      level: process.env.LOG_LEVEL || 'info',
      messageKey: 'message',
      formatters: {
        level(label) {
          return { level: label.toUpperCase() };
        },
      },
      redact: {
        paths: ['authorization', 'Authorization', 'headers.authorization', 'headers.Authorization'],
        censor: '[REDACTED]',
      },
      timestamp: stdTimeFunctions.isoTime,
    },
    output ?? destination({ dest: 1, sync: true }),
  );
}

// Created on first use inside the handler's protected path (#144), so an
// invalid LOG_LEVEL cannot fail the module import.
let baseLogger: Logger | undefined;

export function createInvocationLogger(context?: FunctionContext): Logger {
  const logger = (baseLogger ??= createLogger());

  return context?.requestId ? logger.child({ request_id: context.requestId }) : logger;
}
