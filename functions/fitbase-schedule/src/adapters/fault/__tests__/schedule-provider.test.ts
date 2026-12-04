import assert from 'node:assert/strict';
import test from 'node:test';

import { createUnavailableScheduleProvider, createUnconfiguredScheduleProvider } from '../schedule-provider';

test('the unconfigured fault fails at provider creation with its own code', () => {
  assert.throws(() => createUnconfiguredScheduleProvider(), { code: 'stand_provider_fault' });
});

test('the unavailable fault fails at schedule read with its own code', async () => {
  const provider = createUnavailableScheduleProvider();

  await assert.rejects(provider.getSchedule('2026-12-01', '2026-12-07'), { code: 'stand_schedule_fault' });
});
