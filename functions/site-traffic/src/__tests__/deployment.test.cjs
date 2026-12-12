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

test('legacy_traffic_is_discarded without reading the body or writing to stdout or stderr', () => {
  const invocation = `
    const assert = require('node:assert/strict');
    const { handler } = require(process.argv[1]);
    const origin = 'https://zvenfit.ru';
    const event = { httpMethod: 'POST', headers: { origin } };
    let bodyRead = false;
    const readable = { ...event, body: JSON.stringify({
      page_view_id: '9a1a608f-110d-47ac-a260-32029540dbe9',
      url: 'https://zvenfit.ru/raspisanie/?utm_source=test',
      referrer: 'https://yandex.ru/search/?text=zvenfit',
    }) };
    const unreadable = { ...event, get body() {
      bodyRead = true;
      throw new Error('body unavailable');
    } };
    (async () => {
      for (const input of [readable, { ...event, body: '{' }, unreadable]) {
        const result = await handler(input);
        assert.equal(result.statusCode, 204);
        assert.equal(result.body, '');
        assert.equal(result.headers['Access-Control-Allow-Origin'], origin);
      }
      assert.equal(bodyRead, false);
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', invocation, require.resolve('../../build/index.js')], {
    encoding: 'utf8',
    env: { ...process.env, ALLOWED_ORIGINS: 'https://zvenfit.ru' },
    timeout: 10_000,
  });
  assert.ifError(child.error);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, '');
  assert.equal(child.status, 0);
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
