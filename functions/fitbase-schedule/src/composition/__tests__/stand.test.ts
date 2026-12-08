import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createUnavailableScheduleProvider,
  createUnconfiguredScheduleProvider,
} from '../../adapters/fault/schedule-provider';
import { createSyntheticScheduleProvider } from '../../adapters/synthetic/schedule-provider';
import { createStandHandler } from '../stand';

const event = {
  httpMethod: 'GET',
  headers: { origin: 'https://zvenfit.ru' },
  queryStringParameters: { from: '2026-12-01', to: '2026-12-07' },
};

// Event records of the built stand are checked in deployment.test.cjs, which
// runs each artifact in a separate process and reads its stdout.
test('unconfigured fault reproduces the production HTTP 500 branch', async () => {
  const result = await createStandHandler(createUnconfiguredScheduleProvider)(event);

  assert.equal(result.statusCode, 500);
  assert.deepEqual(JSON.parse(result.body), { ok: false, error: 'server_misconfigured' });
});

test('unavailable fault reproduces the production HTTP 502 branch', async () => {
  const result = await createStandHandler(createUnavailableScheduleProvider)(event);

  assert.equal(result.statusCode, 502);
  assert.deepEqual(JSON.parse(result.body), { ok: false, error: 'fitbase_unreachable' });
});

test('the synthetic stand serves a non-empty schedule', async () => {
  const result = await createStandHandler(createSyntheticScheduleProvider)(event);

  assert.equal(result.statusCode, 200);
  assert.ok(JSON.parse(result.body).count > 0);
});
