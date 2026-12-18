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

test('production and staging artifacts export only their cloud handler', () => {
  const compiledFunction = require('../../build/index.js');
  const compiledStagingFunction = require('../../build-staging/entrypoints/staging.js');

  assert.equal(typeof compiledFunction.handler, 'function');
  assert.deepEqual(Object.keys(compiledFunction), ['handler']);
  assert.equal(typeof compiledStagingFunction.handler, 'function');
  assert.deepEqual(Object.keys(compiledStagingFunction), ['handler']);
});

test('synthetic data and Fitbase integration are physically isolated between artifacts', () => {
  const productionRoot = path.resolve(__dirname, '../../build');
  const stagingRoot = path.resolve(__dirname, '../../build-staging');
  const productionSource = javascriptSource(productionRoot);
  const stagingSource = javascriptSource(stagingRoot);

  assert.equal(fs.existsSync(path.join(productionRoot, 'entrypoints/staging.js')), false);
  assert.equal(fs.existsSync(path.join(productionRoot, 'adapters/synthetic')), false);
  assert.equal(fs.existsSync(path.join(stagingRoot, 'adapters/fitbase')), false);
  assert.doesNotMatch(productionSource, /fixture-|ZvenFit Staging|Тест: групповая тренировка/);
  assert.doesNotMatch(stagingSource, /FITBASE_API_TOKEN|api\.fitbase|fitbase_schedule_|fitbase_unreachable/);
  assert.doesNotMatch(productionSource, /staging_schedule_|schedule_unavailable/);
  assert.doesNotMatch(`${productionSource}\n${stagingSource}`, /SCHEDULE_PROVIDER/);
});

const STAND_ENTRYPOINTS = {
  provider: { statusCode: 500, event: 'fitbase_schedule_misconfigured', errorCode: 'stand_provider_fault' },
  schedule: { statusCode: 502, event: 'fitbase_schedule_error', errorCode: 'stand_schedule_fault' },
  none: { statusCode: 200, event: null, errorCode: null },
};

const RESULT_FD = 3;

// Runs a built handler in a clean process: stdout and stderr are what the
// platform would collect, the handler result travels on a separate pipe.
function invokeBuilt(entry, { requestId, env = {} }) {
  const script = `
    const { writeSync } = require('node:fs');
    const { handler } = require(${JSON.stringify(entry)});
    handler(
      { httpMethod: 'GET', headers: { origin: 'https://zvenfit.ru' }, queryStringParameters: { from: '2026-12-01', to: '2026-12-07' } },
      { requestId: ${JSON.stringify(requestId)} },
    ).then(result => writeSync(${RESULT_FD}, JSON.stringify(result)));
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

function invokeBuiltStand(name, env) {
  return invokeBuilt(path.resolve(__dirname, `../../build-stand/entrypoints/stand-${name}.js`), {
    requestId: `stand-${name}`,
    env,
  });
}

function assertCorsResponse(result, statusCode, body) {
  assert.equal(result.statusCode, statusCode);
  assert.equal(result.headers['Access-Control-Allow-Origin'], 'https://zvenfit.ru');
  assert.equal(result.headers.Vary, 'Origin');
  if (body) {
    assert.deepEqual(JSON.parse(result.body), body);
  }
}

const LOG_WRITE_FAILED = {
  level: 'ERROR',
  message: 'fitbase_schedule_log_write_failed',
  event: 'fitbase_schedule_log_write_failed',
};

test('the isolated stand artifact uses production event names without the Fitbase adapter', () => {
  const productionRoot = path.resolve(__dirname, '../../build');
  const stagingRoot = path.resolve(__dirname, '../../build-staging');
  const standRoot = path.resolve(__dirname, '../../build-stand');
  const standSource = javascriptSource(standRoot);

  assert.equal(fs.existsSync(path.join(standRoot, 'adapters/fitbase')), false);
  assert.doesNotMatch(standSource, /FITBASE_API_TOKEN|api\.fitbase|STAND_FAULT|process\.env\.[A-Z_]*MODE/);
  assert.doesNotMatch(standSource, /staging_schedule_|schedule_unavailable/);

  for (const name of Object.keys(STAND_ENTRYPOINTS)) {
    const compiled = require(path.join(standRoot, `entrypoints/stand-${name}.js`));
    assert.deepEqual(Object.keys(compiled), ['handler']);
  }

  // Fault injection never ships to production or the regular staging site.
  for (const root of [productionRoot, stagingRoot]) {
    assert.equal(fs.existsSync(path.join(root, 'adapters/fault')), false);
    assert.equal(fs.existsSync(path.join(root, 'composition/stand.js')), false);
    assert.doesNotMatch(javascriptSource(root), /stand_provider_fault|stand_schedule_fault/);
  }
});

test('each built stand entrypoint writes exactly the production record of its branch', () => {
  for (const [name, expected] of Object.entries(STAND_ENTRYPOINTS)) {
    const { result, records, stderr } = invokeBuiltStand(name);

    assert.equal(result.statusCode, expected.statusCode, name);
    // The primary record was written, so no fallback line follows it.
    assert.deepEqual(stderr, [], name);
    if (expected.event === null) {
      assert.deepEqual(records, [], name);
      assert.ok(JSON.parse(result.body).count > 0, name);
      continue;
    }
    assert.equal(records.length, 1, name);
    assert.equal(records[0].message, expected.event, name);
    assert.equal(records[0].level, 'ERROR', name);
    assert.equal(records[0].error_code, expected.errorCode, name);
    assert.equal(records[0].request_id, `stand-${name}`, name);
  }
});

// An invalid LOG_LEVEL makes Pino throw on creation (#141). The module still
// loads, every branch keeps its status, body and CORS headers, and only the
// failure branches leave the fixed diagnostic line in stderr.
test('a built production function keeps its response when the logger cannot be created', () => {
  const entry = path.resolve(__dirname, '../../build/index.js');
  const baseline = invokeBuilt(entry, { requestId: 'production-invalid-level' });
  const { result, records, stderr } = invokeBuilt(entry, {
    requestId: 'production-invalid-level',
    env: { LOG_LEVEL: 'informational' },
  });

  assertCorsResponse(result, 500, { ok: false, error: 'server_misconfigured' });
  // Status, body and every header equal the run with a working logger.
  assert.deepEqual(result, baseline.result);
  assert.equal(baseline.records.length, 1);
  assert.deepEqual(records, []);
  assert.deepEqual(stderr, [LOG_WRITE_FAILED]);
});

test('each built stand entrypoint keeps its response when the logger cannot be created', () => {
  for (const [name, expected] of Object.entries(STAND_ENTRYPOINTS)) {
    const baseline = invokeBuiltStand(name);
    const { result, records, stderr } = invokeBuiltStand(name, { LOG_LEVEL: 'informational' });

    assertCorsResponse(result, expected.statusCode);
    // Status, body and every header equal the run with a working logger.
    assert.deepEqual(result, baseline.result, name);
    assert.deepEqual(records, [], name);
    assert.deepEqual(stderr, expected.event === null ? [] : [LOG_WRITE_FAILED], name);
  }
});

test('application handler depends on a provider port instead of concrete adapters', () => {
  const handlerSource = fs.readFileSync(path.resolve(__dirname, '../handler.ts'), 'utf8');

  assert.doesNotMatch(handlerSource, /process\.env|from ['"].*fitbase|from ['"].*providers|provider\.name/);
  assert.match(handlerSource, /createHandler\(dependencies: HandlerDependencies\)/);
  assert.match(handlerSource, /dependencies\.providerFactory\(\)/);
});

// Runtime faults (#123): the platform, not the application, must report them, so each built entrypoint is
// checked by what a clean Node process observes. No runtime flag selects a fault, and none of them reaches
// the production or staging artifact.
const STAND_RUNTIME_FAULTS = ['timeout', 'oom', 'init'];

function runBuiltStand(name, { timeoutMs, before = '' }) {
  const entry = path.resolve(__dirname, `../../build-stand/entrypoints/stand-${name}.js`);
  const script = `
    const { writeSync } = require('node:fs');
    ${before}
    const { handler } = require(${JSON.stringify(entry)});
    writeSync(${RESULT_FD}, 'loaded\\n');
    handler({ httpMethod: 'GET', headers: {}, queryStringParameters: null }, { requestId: 'stand-${name}' }).then(result => {
      const { rss, arrayBuffers } = process.memoryUsage();
      writeSync(${RESULT_FD}, JSON.stringify({ result, rss, arrayBuffers, holds: globalThis.standHolds }) + '\\n');
    });
  `;

  return spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    timeout: timeoutMs,
  });
}

test('runtime fault entrypoints exist only in the stand artifact and take no runtime flag', () => {
  const standRoot = path.resolve(__dirname, '../../build-stand');
  for (const root of ['../../build', '../../build-staging']) {
    const source = javascriptSource(path.resolve(__dirname, root));
    assert.doesNotMatch(source, /stand_timeout_not_reached|stand_oom_not_reached|module initialisation failure/, root);
    assert.equal(fs.existsSync(path.resolve(__dirname, root, 'stand')), false, root);
  }
  const entrypoints = STAND_RUNTIME_FAULTS.map(name => path.join(standRoot, `entrypoints/stand-${name}.js`));
  for (const entry of entrypoints) {
    assert.ok(fs.existsSync(entry), entry);
  }
  // Neither the fault module nor its entrypoints read the environment.
  const entrySource = entrypoints.map(entry => fs.readFileSync(entry, 'utf8')).join('\n');
  assert.doesNotMatch(`${javascriptSource(path.join(standRoot, 'stand'))}\n${entrySource}`, /process\.env/);
  for (const entry of entrypoints.filter(entry => !entry.endsWith('stand-init.js'))) {
    assert.deepEqual(Object.keys(require(entry)), ['handler'], entry);
  }
});

test('stand-init throws while the module loads, before a handler exists', () => {
  const child = runBuiltStand('init', { timeoutMs: 10_000 });
  assert.notEqual(child.status, 0);
  assert.equal(child.output[RESULT_FD], '');
  assert.match(child.stderr, /stand: module initialisation failure/);
});

test('stand-timeout holds past the 15 s execution timeout and answers within the 60 s client limit', () => {
  const { STAND_TIMEOUT_HOLD_MS } = require('../../build-stand/stand/runtime-faults.js');
  // The stand calls it with curl --max-time 60 (docs/monitoring-operations.md): with room for a cold start, a
  // platform that does not stop the call still answers stand_timeout_not_reached before the caller aborts.
  assert.ok(
    STAND_TIMEOUT_HOLD_MS >= 2 * 15_000 && STAND_TIMEOUT_HOLD_MS <= 60_000 - 10_000,
    `${STAND_TIMEOUT_HOLD_MS}`,
  );
  // The timer is shortened in the child: the built handler asks for exactly that hold and only then answers.
  const child = runBuiltStand('timeout', {
    timeoutMs: 10_000,
    before: `globalThis.standHolds = []; const realSetTimeout = setTimeout;
      globalThis.setTimeout = (callback, ms, ...args) => (globalThis.standHolds.push(ms), realSetTimeout(callback, 0, ...args));`,
  });
  assert.equal(child.status, 0, child.stderr);
  const { result, holds } = JSON.parse(child.output[RESULT_FD].split('\n')[1]);
  assert.deepEqual(holds, [STAND_TIMEOUT_HOLD_MS]);
  assert.equal(result.statusCode, 500);
  const body = { ok: false, error: 'stand_timeout_not_reached', held_ms: STAND_TIMEOUT_HOLD_MS };
  assert.deepEqual(JSON.parse(result.body), body);
  assert.equal(`${child.stdout}${child.stderr}`, '');
});

test('stand-oom keeps allocating memory far past the 128 MB function limit', () => {
  const { STAND_OOM_LIMIT_BYTES } = require('../../build-stand/stand/runtime-faults.js');
  assert.ok(STAND_OOM_LIMIT_BYTES >= 4 * 128 * 1024 * 1024);
  // Without a platform limit the handler reaches its own bound and says the OOM was not tested.
  const child = runBuiltStand('oom', { timeoutMs: 60_000 });
  assert.equal(child.status, 0, child.stderr);
  const { result, rss, arrayBuffers } = JSON.parse(child.output[RESULT_FD].split('\n')[1]);
  assert.equal(result.statusCode, 500);
  assert.equal(JSON.parse(result.body).error, 'stand_oom_not_reached');
  // Held buffer memory on every host; resident pages only on Linux (CI): a macOS host may compress them and report
  // a lower RSS. Whether the platform stops the function at its memory limit is what the stand checks.
  assert.ok(arrayBuffers >= STAND_OOM_LIMIT_BYTES, `arrayBuffers ${arrayBuffers}`);
  if (process.platform === 'linux') {
    assert.ok(rss >= STAND_OOM_LIMIT_BYTES, `rss ${rss}`);
  }
  assert.equal(child.stdout, '');
});
