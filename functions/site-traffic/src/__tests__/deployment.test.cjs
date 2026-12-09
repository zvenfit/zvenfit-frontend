'use strict';

/* eslint-disable @typescript-eslint/no-var-requires */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('deployment artifact exposes only the Cloud Function handler', () => {
  const compiledFunction = require('../../build/index.js');

  assert.equal(typeof compiledFunction.handler, 'function');
  assert.deepEqual(Object.keys(compiledFunction), ['handler']);
});

test('deployment artifact contains no stateful analytics chain', () => {
  const buildDirectory = path.resolve(__dirname, '../../build');
  const source = fs
    .readdirSync(buildDirectory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
    .join('\n');

  assert.doesNotMatch(source, /Lockbox|HMAC|Object Storage|state\/sessions|session_timeout/i);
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
// loads and the page view keeps its 204 with CORS headers; only the record is lost.
test('a built function keeps its response when the logger cannot be created', () => {
  const entry = path.resolve(__dirname, '../../build/index.js');
  const event = {
    httpMethod: 'POST',
    headers: { origin: 'https://zvenfit.ru', 'user-agent': 'Mozilla/5.0' },
    body: JSON.stringify({ page_view_id: 'view-1', url: 'https://zvenfit.ru/', referrer: '', webdriver: false }),
  };
  const baseline = invokeBuilt(entry, { event, requestId: 'traffic-invalid-level' });
  const { result, records, stderr } = invokeBuilt(entry, {
    event,
    requestId: 'traffic-invalid-level',
    env: { LOG_LEVEL: 'informational' },
  });

  assert.equal(result.statusCode, 204);
  assert.equal(result.headers['Access-Control-Allow-Origin'], 'https://zvenfit.ru');
  assert.deepEqual(result, baseline.result);
  assert.equal(baseline.records.length, 1);
  assert.equal(baseline.records[0].event, 'site_page_view');
  assert.deepEqual(records, []);
  assert.deepEqual(stderr, []);
});
