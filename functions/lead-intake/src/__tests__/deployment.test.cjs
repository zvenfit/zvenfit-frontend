'use strict';

/* eslint-disable @typescript-eslint/no-var-requires */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function javascriptSource(directory) {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const target = path.join(directory, entry.name);

      return entry.isDirectory()
        ? [javascriptSource(target)]
        : entry.name.endsWith('.js')
          ? [fs.readFileSync(target, 'utf8')]
          : [];
    })
    .join('\n');
}

test('production and staging artifacts expose separate cloud handlers', () => {
  const compiledFunction = require('../../build/index.js');
  const compiledStagingFunction = require('../../build-staging/entrypoints/staging.js');

  assert.equal(typeof compiledFunction.handler, 'function');
  assert.equal(typeof compiledStagingFunction.handler, 'function');
});

test('discard notification adapter and Telegram adapter are physically isolated', () => {
  const productionRoot = path.resolve(__dirname, '../../build');
  const stagingRoot = path.resolve(__dirname, '../../build-staging');
  const productionSource = javascriptSource(productionRoot);
  const stagingSource = javascriptSource(stagingRoot);

  assert.equal(fs.existsSync(path.join(productionRoot, 'entrypoints/staging.js')), false);
  assert.equal(fs.existsSync(path.join(productionRoot, 'adapters/notification/discard-sink.js')), false);
  assert.equal(fs.existsSync(path.join(stagingRoot, 'telegram')), false);
  assert.doesNotMatch(productionSource, /discardNotification|external side effect/);
  assert.doesNotMatch(stagingSource, /api\.telegram\.org|TELEGRAM_BOT_TOKEN|TELEGRAM_CHAT_ID/);
  assert.doesNotMatch(`${productionSource}\n${stagingSource}`, /TELEGRAM_DELIVERY_MODE/);
});

test('application handler depends on ports instead of concrete infrastructure', () => {
  const handlerSource = fs.readFileSync(path.resolve(__dirname, '../handler.ts'), 'utf8');

  assert.doesNotMatch(handlerSource, /process\.env|from ['"].*telegram|from ['"].*ydb/);
  assert.doesNotMatch(handlerSource, /createInvocationLogger|createInvocationMetrics|randomUUID/);
  assert.match(handlerSource, /createHandler\(dependencies: HandlerDependencies\)/);
});

const RESULT_FD = 3;

// Runs a built handler in a clean process: stdout and stderr are what the
// platform would collect, the handler result travels on a separate pipe.
function invokeBuilt(entry, { event, requestId, env = {} }) {
  const script = `
    const { writeSync } = require('node:fs');
    const { handler } = require(${JSON.stringify(entry)});
    handler(${JSON.stringify(event)}, { requestId: ${JSON.stringify(requestId)} }).then(result =>
      writeSync(${RESULT_FD}, JSON.stringify(result)),
    );
  `;
  const child = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  });
  assert.equal(child.status, 0, child.stderr);
  const lines = output =>
    output
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line));

  return { result: JSON.parse(child.output[RESULT_FD]), records: lines(child.stdout), stderr: lines(child.stderr) };
}

// An invalid LOG_LEVEL makes Pino throw on creation (#144). The module still
// loads and a request that needs no YDB keeps its status, body and headers;
// it is not a failure response, so no fallback line is written.
test('a built production function keeps its response when the logger cannot be created', () => {
  const entry = path.resolve(__dirname, '../../build/index.js');
  const event = {
    httpMethod: 'POST',
    headers: { origin: 'https://zvenfit.ru', 'content-type': 'text/plain' },
    body: '{}',
  };
  const baseline = invokeBuilt(entry, { event, requestId: 'lead-invalid-level' });
  const { result, records, stderr } = invokeBuilt(entry, {
    event,
    requestId: 'lead-invalid-level',
    env: { LOG_LEVEL: 'informational' },
  });

  assert.equal(result.statusCode, 415);
  assert.equal(result.headers['Access-Control-Allow-Origin'], 'https://zvenfit.ru');
  assert.deepEqual(result, baseline.result);
  assert.equal(baseline.records.length, 1);
  assert.equal(baseline.records[0].event, 'lead_submission_blocked');
  assert.deepEqual(records, []);
  assert.deepEqual(stderr, []);
});

// Without YDB_CONNECTION_STRING the YDB client fails before any network call,
// so a valid lead gets the 503 branch offline. With a working logger the
// failure is recorded on stdout; when the logger cannot be created, exactly
// one fixed line goes to stderr through the composition's fallback wiring.
for (const [name, file] of [
  ['production', '../../build/index.js'],
  ['staging', '../../build-staging/entrypoints/staging.js'],
]) {
  test(`a built ${name} function keeps the 503 and writes one fallback line when its record is lost`, () => {
    const entry = path.resolve(__dirname, file);
    const event = {
      httpMethod: 'POST',
      headers: { origin: 'https://zvenfit.ru', 'content-type': 'application/json' },
      body: JSON.stringify({
        submission_id: '1cc32f4f-8f06-4dc8-915f-92955c829523',
        name: 'Анна',
        phone: '+7 (999) 111-22-33',
        service: 'Telegram',
        telegram_username: '@anna',
      }),
    };
    const baseline = invokeBuilt(entry, { event, requestId: 'lead-storage-error' });
    const { result, records, stderr } = invokeBuilt(entry, {
      event,
      requestId: 'lead-storage-error',
      env: { LOG_LEVEL: 'informational' },
    });

    assert.equal(baseline.result.statusCode, 503);
    assert.deepEqual(result, baseline.result);
    assert.ok(baseline.records.some(record => record.event === 'lead_storage_error'));
    assert.deepEqual(baseline.stderr, []);
    assert.deepEqual(records, []);
    assert.deepEqual(stderr, [
      { level: 'ERROR', message: 'lead_intake_log_write_failed', event: 'lead_intake_log_write_failed' },
    ]);
  });
}

// The fallback line carries only the fixed event name: no request data, no
// base fields, one JSON line on stderr and nothing on stdout.
test('the built fallback output writes one fixed line to stderr', () => {
  const logger = path.resolve(__dirname, '../../build/observability/logger.js');
  const child = spawnSync(
    process.execPath,
    ['-e', `require(${JSON.stringify(logger)}).writeLogFailureToStderr('lead_intake_log_write_failed')`],
    { encoding: 'utf8', env: { PATH: process.env.PATH, NODE_ENV: 'production' } },
  );

  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
  assert.equal(
    child.stderr,
    '{"level":"ERROR","message":"lead_intake_log_write_failed","event":"lead_intake_log_write_failed"}\n',
  );
});
