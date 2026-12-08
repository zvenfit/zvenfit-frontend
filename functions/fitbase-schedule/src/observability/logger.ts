import { writeSync } from 'node:fs';
import { destination, pino, stdTimeFunctions, type DestinationStream, type Logger } from 'pino';

import { safeErrorFields } from './errors';

import type { FunctionContext, LoggerLike } from '../types';

const SERVICE = 'zvenfit-fitbase-schedule';
const APPLICATION = 'zvenfit-frontend';
const REDACT_PATHS = [
  'name',
  'phone',
  'telegram_username',
  'telegramUsername',
  'utm',
  'body',
  'payload',
  'token',
  'access_token',
  'authorization',
  'Authorization',
  'headers.authorization',
  'headers.Authorization',
  'req.body',
  'req.headers.authorization',
  'request.body',
  'request.headers.authorization',
  'context.token',
] as const;

export function createLogger(destination?: DestinationStream): Logger {
  const output = destination ?? destinationStream();

  return pino(
    {
      base: {
        application: APPLICATION,
        environment: process.env.NODE_ENV || 'production',
        service: SERVICE,
      },
      level: process.env.LOG_LEVEL || 'info',
      messageKey: 'message',
      formatters: {
        level(label) {
          return { level: label.toUpperCase() };
        },
      },
      redact: {
        paths: [...REDACT_PATHS],
        censor: '[REDACTED]',
      },
      timestamp: stdTimeFunctions.isoTime,
    },
    output,
  );
}

function destinationStream(): DestinationStream {
  return destination({ dest: 1, sync: true });
}

// Created on first use inside the handler's protected logger factory (#141), so
// an invalid LOG_LEVEL cannot fail the module import.
let baseLogger: Logger | undefined;

export function createInvocationLogger(context?: FunctionContext, destination?: DestinationStream): Logger {
  const invocationLogger = destination ? createLogger(destination) : (baseLogger ??= createLogger());

  return context?.requestId ? invocationLogger.child({ request_id: context.requestId }) : invocationLogger;
}

export function logScheduleFailure(
  loggerInstance: LoggerLike,
  event: string,
  error: unknown,
  retriable: boolean,
): void {
  loggerInstance.error(
    {
      event,
      ...safeErrorFields(error, { fallbackCode: event, retriable }),
    },
    event,
  );
}

const STDERR_FD = 2;

// One synchronous attempt, no retries: the line carries only the fixed event
// name, never request data, and a failure here is swallowed by the caller.
export function writeLogFailureToStderr(event: string): void {
  writeSync(STDERR_FD, `${JSON.stringify({ level: 'ERROR', message: event, event })}\n`);
}
