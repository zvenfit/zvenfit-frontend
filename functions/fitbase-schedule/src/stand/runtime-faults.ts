import { randomFillSync } from 'node:crypto';

// Runtime faults of the stand (#123): failures the platform reports in its own system lines
// (source="system"), outside the application handler and its logger. Each fault has its own
// entrypoint, so no runtime flag selects it. None of them may ever be the production entrypoint.

// Three times the execution timeout of a stand version (15 s, fixed by the deploy script), so the
// platform stops the invocation before the handler returns. Shorter than the 60 s the caller waits
// (docs/monitoring-operations.md): without that stop the caller still receives
// stand_timeout_not_reached instead of aborting the request itself.
export const STAND_TIMEOUT_HOLD_MS = 45 * 1000;

// The OOM fault allocates past the function memory limit (128 MB) in filled buffers outside the
// V8 heap. Under a cgroup memory limit the kernel kills the process before any V8 heap error; under
// an address-space limit Buffer.allocUnsafe throws RangeError (Array buffer allocation failed) in
// the handler instead. The system line tells which one the platform does.
export const STAND_OOM_CHUNK_BYTES = 16 * 1024 * 1024;
export const STAND_OOM_LIMIT_BYTES = 512 * 1024 * 1024;

type StandResult = { statusCode: number; headers: Record<string, string>; body: string };

function result(statusCode: number, body: Record<string, unknown>): StandResult {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

export function createTimeoutHandler(holdMs = STAND_TIMEOUT_HOLD_MS) {
  return async (): Promise<StandResult> => {
    await new Promise(resolve => setTimeout(resolve, holdMs));

    // Reached only if the platform timeout is longer than holdMs: the stand did not test a timeout.
    return result(500, { ok: false, error: 'stand_timeout_not_reached', held_ms: holdMs });
  };
}

export function createOomHandler(limitBytes = STAND_OOM_LIMIT_BYTES, chunkBytes = STAND_OOM_CHUNK_BYTES) {
  return async (): Promise<StandResult> => {
    const held: Buffer[] = [];
    let allocated = 0;
    while (allocated < limitBytes) {
      // Random bytes make every page resident and incompressible, not only reserved.
      held.push(randomFillSync(Buffer.allocUnsafe(chunkBytes)));
      allocated += chunkBytes;
    }

    // Reached only if the function memory is larger than limitBytes: the stand did not test OOM.
    return result(500, { ok: false, error: 'stand_oom_not_reached', allocated_mb: allocated / 1024 / 1024 });
  };
}

export function failModuleInitialisation(): never {
  throw new Error('stand: module initialisation failure');
}
