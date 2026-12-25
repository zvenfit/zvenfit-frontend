import { AsyncLocalStorage } from 'node:async_hooks';
import { channel, tracingChannel } from 'node:diagnostics_channel';

import { numericStatusCode, safeErrorFields } from './errors';
import { errorChain } from '../error-chain';

import type { JsonObject } from '../types';

export interface OperationState {
  retries: number;
  phases: Record<YdbPhase, PhaseAggregate>;
  phaseFailures: WeakMap<object, PhaseFailure>;
  activePhases: Set<PhaseTrace>;
  pendingSdkFailure?: JsonObject;
  retryFailure?: JsonObject;
  sdkFailure?: { error: object; fields: JsonObject };
}

export type YdbPhase = 'query_execute' | 'session_acquire' | 'session_create';

interface PhaseAggregate {
  attempts: number;
  maxDurationMs: number;
  totalDurationMs: number;
}

interface PhaseTrace {
  operation: OperationState;
  phase: YdbPhase;
  startedAt: number;
  attempt?: RetryAttempt;
}

interface RetryAttempt {
  active: boolean;
  parent?: RetryAttempt;
}

// gRPC CANCELLED can be our own abort. YDB PRECONDITION_FAILED is the expected
// answer for an occupied rate-limit slot. Neither explains a later failure.
const EXPECTED_STATUS_CODES = new Set([1, 400120]);

interface PhaseFailure {
  phase: YdbPhase;
  durationMs: number;
  source: 'error_trace' | 'active_trace';
}

export const operationStorage = new AsyncLocalStorage<OperationState>();
const retryAttemptStorage = new AsyncLocalStorage<RetryAttempt>();
const retryAttempts = new WeakMap<object, RetryAttempt>();
const phaseTraces = new WeakMap<object, PhaseTrace>();
let subscribed = false;

function emptyPhaseAggregate(): PhaseAggregate {
  return { attempts: 0, maxDurationMs: 0, totalDurationMs: 0 };
}

export function createOperationState(): OperationState {
  return {
    retries: 0,
    phaseFailures: new WeakMap(),
    activePhases: new Set(),
    phases: {
      query_execute: emptyPhaseAggregate(),
      session_acquire: emptyPhaseAggregate(),
      session_create: emptyPhaseAggregate(),
    },
  };
}

function isTraceContext(message: unknown): message is object {
  return typeof message === 'object' && message !== null;
}

function isAttemptActive(attempt: RetryAttempt | undefined): boolean {
  for (let current = attempt; current; current = current.parent) {
    if (!current.active) {
      return false;
    }
  }

  return true;
}

function subscribeToPhase(channelName: string, phase: YdbPhase): void {
  tracingChannel(channelName).subscribe({
    start(message) {
      const operation = operationStorage.getStore();
      if (operation && isTraceContext(message)) {
        const trace = { operation, phase, startedAt: Date.now(), attempt: retryAttemptStorage.getStore() };
        phaseTraces.set(message, trace);
        if (isAttemptActive(trace.attempt)) {
          operation.activePhases.add(trace);
        }
      }
    },
    asyncStart(message) {
      if (!isTraceContext(message)) {
        return;
      }

      const trace = phaseTraces.get(message);
      if (!trace) {
        return;
      }

      const durationMs = Math.max(0, Date.now() - trace.startedAt);
      trace.operation.activePhases.delete(trace);
      const aggregate = trace.operation.phases[trace.phase];
      aggregate.attempts += 1;
      aggregate.totalDurationMs += durationMs;
      aggregate.maxDurationMs = Math.max(aggregate.maxDurationMs, durationMs);
    },
    end() {},
    asyncEnd(message) {
      if (isTraceContext(message)) {
        phaseTraces.delete(message);
      }
    },
    error(message) {
      if (!isTraceContext(message) || !('error' in message) || !isTraceContext(message.error)) {
        return;
      }

      const trace = phaseTraces.get(message);
      // Nested acquisition/creation traces can report the same error. Keep
      // the innermost failing phase, without retaining SQL or SDK context.
      if (trace && !trace.operation.phaseFailures.has(message.error)) {
        trace.operation.phaseFailures.set(message.error, {
          phase: trace.phase,
          durationMs: Math.max(0, Date.now() - trace.startedAt),
          source: 'error_trace',
        });
      }
    },
  });
}

export function subscribeToDiagnostics(): void {
  if (subscribed) {
    return;
  }

  channel('ydb:retry.attempt.completed').subscribe(message => {
    const operation = operationStorage.getStore();
    const outcome =
      typeof message === 'object' && message !== null && 'outcome' in message ? message.outcome : undefined;

    if (operation && outcome === 'retried') {
      operation.retries += 1;
      operation.retryFailure = operation.pendingSdkFailure ?? retryErrorFields(operation, undefined, 'sdk');
    }
    if (operation) {
      operation.pendingSdkFailure = undefined;
    }
  });
  // The completed channel has only an outcome/count. Its matching tracing
  // error channel carries the cause, including retries with no backoff.
  const retryChannel = tracingChannel<RetryAttempt>('tracing:ydb:retry.attempt');
  retryChannel.start.bindStore(retryAttemptStorage, message => {
    const attempt = { active: true, parent: retryAttemptStorage.getStore() };
    retryAttempts.set(message, attempt);

    return attempt;
  });
  retryChannel.subscribe({
    start() {},
    end() {},
    asyncStart(message) {
      const attempt = isTraceContext(message) ? retryAttempts.get(message) : undefined;
      if (attempt) {
        attempt.active = false;
      }
      // Retire only this attempt and its descendants, after its error snapshot.
      // Nested credentials retries must preserve their outer SQL/session phase;
      // cancelled RPCs must not contaminate a later attempt while unwinding.
      const operation = operationStorage.getStore();
      for (const trace of operation?.activePhases ?? []) {
        if (!isAttemptActive(trace.attempt)) {
          operation?.activePhases.delete(trace);
        }
      }
    },
    asyncEnd(message) {
      if (isTraceContext(message)) {
        retryAttempts.delete(message);
      }
    },
    error(message) {
      const operation = operationStorage.getStore();
      if (operation && isTraceContext(message) && 'error' in message) {
        operation.pendingSdkFailure = retryErrorFields(operation, message.error, 'sdk');
        rememberSdkFailure(operation, message.error);
      }
    },
  });
  subscribeToPhase('tracing:ydb:query.execute', 'query_execute');
  subscribeToPhase('tracing:ydb:query.session.acquire', 'session_acquire');
  subscribeToPhase('tracing:ydb:query.session.create', 'session_create');
  subscribed = true;
}

function isCancellation(error: unknown): boolean {
  return errorChain(error).some(
    item => item instanceof Error && (item.name === 'TimeoutError' || item.name === 'AbortError'),
  );
}

// Keep the last error reported to an SDK attempt. Our own query timeout and
// read budget also end attempts, but they say nothing about the SDK's cause
// and must neither look like a response nor replace an earlier one.
function rememberSdkFailure(operation: OperationState, error: unknown): void {
  if (!(error instanceof Error) || isCancellation(error)) {
    return;
  }
  const statusCode = numericStatusCode(error);
  if (statusCode !== undefined && EXPECTED_STATUS_CODES.has(statusCode)) {
    return;
  }

  const { error_type, error_code } = safeErrorFields(error, { fallbackCode: 'ydb_error' });
  operation.sdkFailure = {
    error,
    fields: {
      error_type,
      error_code,
      ...(statusCode === undefined ? {} : { status_code: statusCode }),
      retry_source: 'sdk',
      ...failurePhaseFields(operation, error),
    },
  };
}

// The top-level fields already describe an SDK error that ended the operation.
export function sdkFailureFields(operation: OperationState, finalError: unknown): JsonObject {
  const failure = operation.sdkFailure;

  return failure && failure.error !== finalError ? { sdk_error: failure.fields } : {};
}

export function phaseFields(operation: OperationState): JsonObject {
  return {
    query_execute_attempts: operation.phases.query_execute.attempts,
    query_execute_duration_ms: operation.phases.query_execute.totalDurationMs,
    query_execute_max_duration_ms: operation.phases.query_execute.maxDurationMs,
    session_acquire_attempts: operation.phases.session_acquire.attempts,
    session_acquire_duration_ms: operation.phases.session_acquire.totalDurationMs,
    session_acquire_max_duration_ms: operation.phases.session_acquire.maxDurationMs,
    session_create_attempts: operation.phases.session_create.attempts,
    session_create_duration_ms: operation.phases.session_create.totalDurationMs,
    session_create_max_duration_ms: operation.phases.session_create.maxDurationMs,
  };
}

export function retryErrorFields(
  operation: OperationState,
  error: unknown,
  source: 'sdk' | 'read_fallback',
): JsonObject {
  return {
    ...safeErrorFields(error, { fallbackCode: 'ydb_retry_cause_unavailable', retriable: true }),
    retry_source: source,
    ...failurePhaseFields(operation, error),
  };
}

export function failurePhaseFields(operation: OperationState, error: unknown): JsonObject {
  let failure = errorChain(error)
    .map(item => operation.phaseFailures.get(item as object))
    .find(item => item !== undefined);

  if (!failure && isCancellation(error) && isTraceContext(error)) {
    // SDK abortable() can reject before ExecuteQuery/Session.open unwinds.
    // Snapshot the innermost active trace at cancellation, rather than guessing
    // from completed durations (which may belong to an earlier attempt).
    const rank: Record<YdbPhase, number> = { session_acquire: 0, session_create: 1, query_execute: 2 };
    const active = [...operation.activePhases].sort((a, b) => rank[b.phase] - rank[a.phase])[0];
    if (active) {
      failure = { phase: active.phase, durationMs: Math.max(0, Date.now() - active.startedAt), source: 'active_trace' };
      operation.phaseFailures.set(error, failure);
    }
  }

  return {
    phase: failure?.phase ?? 'unknown',
    ...(failure ? { phase_source: failure.source, failed_phase_duration_ms: failure.durationMs } : {}),
  };
}
