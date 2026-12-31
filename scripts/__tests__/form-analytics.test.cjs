// Runtime unit tests: evaluate the shipped scripts with a minimal DOM and a fake API.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const ID_KEY = 'lead_id';
const runtimeFiles = () => ['lead-form.js'];

function response(status = 202, data = { ok: true, [ID_KEY]: 'saved-submission' }) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

function mount(kind, fetchResult = async () => response(), dataLayer) {
  const listeners = {};
  const ready = [];
  const calls = [];
  const attributes = {};
  const node = (value = '') => ({
    value,
    style: {},
    focus() {},
    setAttribute() {},
    addEventListener() {},
  });
  const fields = Object.fromEntries(
    ['name', 'phone', 'service', 'telegram_username', 'website', 'company_website'].map(name => [
      `[name="${name}"]`,
      node(['website', 'company_website'].includes(name) ? '' : name === 'service' ? 'Phone' : 'synthetic-test-value'),
    ]),
  );
  const button = node('Отправить');
  const buttonListeners = {};
  button.addEventListener = (event, callback) => {
    buttonListeners[event] = callback;
  };
  const click = () => buttonListeners.click?.();
  const success = node();
  const error = node();
  error.firstElementChild = node();
  error.querySelector = () => error.firstElementChild;
  const form = {
    style: {},
    dataset: { consentVersion: 'test', consentMode: 'submit' },
    querySelector: selector => (selector === '[type="submit"]' ? button : fields[selector] || null),
    addEventListener: (event, callback) => {
      listeners[event] = callback;
    },
    setAttribute: (key, value) => {
      attributes[key] = value;
    },
    reset() {},
  };
  const root = { querySelector: selector => (selector === '.success-message' ? success : error) };
  let serial = 0;
  const createId = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
  const window = {
    ZVENFIT_LEAD_API: 'https://example.invalid/lead',
    dataLayer,
    crypto: { randomUUID: createId },
    __ZVENFIT_CREATE_SUBMISSION_ID: createId,
  };
  const document = {
    addEventListener: (event, callback) => {
      if (event === 'DOMContentLoaded') ready.push(callback);
    },
    querySelectorAll: () => [],
    querySelector(selector) {
      if (selector === (kind === 'lead' ? '#wf-form-tg-send' : '#wf-form-Form')) return form;
      if (selector === (kind === 'lead' ? '#tg-send' : '#newsletter-send')) return root;
      return null;
    },
  };
  const context = vm.createContext({
    window,
    document,
    AbortController,
    fetch: async (url, options) => {
      calls.push(JSON.parse(options.body));
      return fetchResult(calls.length);
    },
    setTimeout(callback, delay) {
      // Retry backoffs run immediately; request and success-display timeouts stay pending.
      if (delay < 2000) queueMicrotask(callback);
      return 1;
    },
    clearTimeout() {},
  });
  for (const file of runtimeFiles(kind)) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../src/scripts', file), 'utf8'), context);
  }
  ready.forEach(callback => callback());
  return {
    calls,
    window,
    fields,
    success,
    error,
    button,
    attributes,
    click,
    events: () => Array.from(window.dataLayer || [], event => ({ ...event })),
    conversions: () =>
      Array.from(window.dataLayer || [], event => ({ ...event })).filter(event => event.event === 'form_submitted'),
    submit: () => {
      click();
      return listeners.submit({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    },
  };
}

test('lead form never reads legacy attribution or publishes analytics events', async () => {
  const queue = [{ event: 'legacy' }];
  const app = mount('lead', async () => response(), queue);
  for (const key of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(app.window, key, {
      get() { throw new DOMException('Access denied', 'SecurityError'); },
    });
  }
  app.window.location = { search: '?utm_source=campaign&gclid=click' };
  Object.defineProperty(app.window, '__ZVENFIT_ATTRIBUTION', {
    get() { assert.fail('legacy attribution should not be read'); },
  });
  Object.defineProperty(app.window, '__ZVENFIT_ANALYTICS', {
    get() { assert.fail('legacy analytics should not be read'); },
  });
  app.click();
  await app.submit();
  assert.equal(app.calls.length, 1);
  assert.equal(Object.hasOwn(app.calls[0], 'utm'), false);
  assert.deepEqual(app.events(), [{ event: 'legacy' }]);
  assert.equal(app.success.style.display, 'block');
  assert.equal(app.attributes['aria-busy'], 'false');
});

test('lead form ignores a repeat while sending and keeps the same ID on retry', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const app = mount('lead', async call => call === 1 ? pending : response());
  const sending = app.submit();
  await app.submit();
  assert.equal(app.calls.length, 1);
  assert.equal(app.button.disabled, true);
  resolve(response(503));
  await sending;
  assert.equal(app.error.style.display, 'block');
  await app.submit();
  assert.equal(app.success.style.display, 'block');
  assert.equal(app.calls[0].submission_id, app.calls[1].submission_id);
  await app.submit();
  assert.notEqual(app.calls[1].submission_id, app.calls[2].submission_id);
  assert.deepEqual(app.events(), []);
});

test('automatic network retry keeps the submission ID and creates no analytics events', async () => {
  const app = mount('lead', async call => {
    if (call === 1) throw new TypeError('temporary network failure');
    return response();
  });
  await app.submit();
  assert.equal(app.calls.length, 2);
  assert.equal(app.calls[0].submission_id, app.calls[1].submission_id);
  assert.equal(app.success.style.display, 'block');
  assert.deepEqual(app.events(), []);
});
