import type { ScheduleProvider } from '../../types';

// Fault-injection adapters for the isolated stand (#122). Each one fails at a
// fixed point so the stand composition can reproduce one handler branch.
function faultError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

// Provider creation fails, as with missing Fitbase configuration → HTTP 500.
export function createUnconfiguredScheduleProvider(): ScheduleProvider {
  throw faultError('stand_provider_fault');
}

// Schedule read fails, as with an unreachable Fitbase → HTTP 502.
export function createUnavailableScheduleProvider(): ScheduleProvider {
  return {
    async getSchedule() {
      throw faultError('stand_schedule_fault');
    },
  };
}
