import assert from 'node:assert/strict';
import test from 'node:test';

import { createProductionDependencies } from '../production';
import { STAND_MAX_ATTEMPTS } from '../stand';

// Records and responses of the stand are checked in deployment.test.cjs, which
// runs each built entrypoint in a separate process and reads its stdout.
test('the stand exhausts the same number of Telegram attempts as production', () => {
  assert.equal(STAND_MAX_ATTEMPTS, createProductionDependencies({}).maxAttempts());
});
