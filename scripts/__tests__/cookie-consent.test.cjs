'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const KEY = 'zvenfit_cookie_consent';
const ORIGIN = 'https://zvenfit.ru';
const SENT = 'zvenfit:analytics:sent';
const READY = 'zvenfit:analytics:ready';
const START = 'zvenfit:analytics:start';
const HIT = 'zvenfit:analytics:hit';
const attemptBase = 512 * 123;
const firstAttempt = attemptBase + 1;
const now = 1_783_000_000_000;
const durationMs = 1000;
const valid = { version: 'v1', choice: 'allow', decidedAt: now - 1, expiresAt: now + durationMs - 1 };
const allowlist = { utm_source: ['fixture'], utm_medium: ['browser'], utm_campaign: ['approved'] };

function mount({ saved, savedSession, readBlocked = false, writeBlocked = false, mode = 'fixture', search = '', referrer = '' } = {}) {
  const calls = [];
  const frames = [];
  const handlers = {};
  const writes = [];
  let searchReads = 0;
  let contents = saved;
  let session = savedSession;
  let failReadBack = false;
  let failRollback = false;
  const element = () => ({
    hidden: false,
    addEventListener(name, listener) { this[name] = listener; },
    setAttribute() {},
    focus() {},
  });
  const accept = element();
  const deny = element();
  const status = element();
  const banner = {
    ...element(),
    hidden: true,
    dataset: { cookieConsent: JSON.stringify({ mode, version: valid.version, durationMs, origin: ORIGIN, path: '/', allowlist, cookies: [], attemptBase }) },
    querySelector: name => ({ '[data-cookie-allow]': accept, '[data-cookie-deny]': deny, '[data-cookie-status]': status })[name],
  };
  const document = {
    querySelector: name => name === '[data-cookie-consent]' ? banner : null,
    visibilityState: 'visible',
    documentElement: { style: { setProperty() {}, removeProperty() {} } },
    body: { append: frame => frames.push(frame) },
    referrer,
    addEventListener(name, listener) { handlers[name] = listener; },
    createElement() {
      return {
        ...element(),
        contentWindow: { postMessage: (message, target) => calls.push({ message: JSON.parse(JSON.stringify(message)), target }) },
        remove() { this.removed = true; },
      };
    },
  };
  const window = {
    navigator: { locks: { request(name, action) { assert.equal(name, KEY); action(); return Promise.resolve(); } } },
    location: { origin: ORIGIN, hostname: 'zvenfit.ru', protocol: 'https:', get search() { searchReads++; return search; } },
    localStorage: {
      getItem(key) {
        assert.equal(key, KEY);
        if (readBlocked) throw new Error('blocked');
        if (failReadBack && contents) throw new Error('blocked read-back');
        return contents ?? null;
      },
      setItem(key, value) {
        assert.equal(key, KEY);
        if (writeBlocked || (failRollback && contents !== undefined)) throw new Error('blocked');
        contents = value;
        writes.push(JSON.parse(value)?.choice);
      },
      removeItem(key) {
        if (key !== KEY) return;
        if (writeBlocked || failRollback) throw new Error('blocked removal');
        contents = undefined;
      },
    },
    sessionStorage: {
      getItem(key) { assert.equal(key, KEY); return session ?? null; },
      setItem(key, value) { assert.equal(key, KEY); session = value; },
      removeItem(key) { if (key === KEY) session = undefined; },
    },
    addEventListener(name, listener) { handlers[name] = listener; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../src/scripts/cookie-consent.js'), 'utf8'), {
    window, document, URL, URLSearchParams, TextEncoder, Date: { now: () => now }, setTimeout: () => 1, clearTimeout() {},
  });
  return {
    accept: () => accept.click(), deny: () => deny.click(), banner, status, calls, frames, handlers, writes,
    get searchReads() { return searchReads; },
    get choice() { return JSON.parse(contents ?? 'null')?.choice; },
    get session() { return session; },
    blockWrites() { writeBlocked = true; },
    unblockWrites() { writeBlocked = false; },
    blockReadBack() { failReadBack = true; },
    blockRollback() { failRollback = true; },
    get saved() { return contents; },
    fromFrame(type, attempt = firstAttempt) {
      handlers.message({ origin: 'null', source: frames[0].contentWindow, data: { type, attempt } });
    },
  };
}

test('decision_record_fail_closed', () => {
  const cases = [undefined, '{', JSON.stringify({ ...valid, version: 'old' }),
    JSON.stringify({ ...valid, unexpected: true }),
    JSON.stringify({ ...valid, decidedAt: now - durationMs, expiresAt: now }),
    JSON.stringify({ ...valid, decidedAt: now + 1, expiresAt: now + durationMs + 1 }),
    JSON.stringify({ ...valid, expiresAt: now + 1 }),
  ];
  for (const saved of cases) {
    const app = mount({ saved });
    assert.equal(app.banner.hidden, false);
    assert.equal(app.frames.length, 0);
    assert.equal(app.searchReads, 0);
    assert.equal(app.saved, undefined);
    app.deny();
    assert.equal(app.banner.hidden, true);
    assert.equal(app.saved, undefined);
  }
  const denied = mount({ saved: JSON.stringify({ ...valid, choice: 'deny' }) });
  assert.equal(denied.banner.hidden, false);
  assert.equal(denied.frames.length, 0);
  denied.deny();
  denied.handlers.visibilitychange();
  assert.equal(denied.banner.hidden, true);

  const accepted = mount({ saved: JSON.stringify(valid) });
  assert.equal(accepted.banner.hidden, true);
  assert.equal(accepted.frames.length, 1);
});

test('decision_storage_failure_fail_closed', () => {
  for (const blocked of [{ readBlocked: true }, { writeBlocked: true }]) {
    const app = mount({ saved: JSON.stringify(valid), ...blocked });
    assert.equal(app.frames.length, 0);
    assert.equal(app.searchReads, 0);
    assert.match(app.status.textContent, /проверить/i);
    app.accept();
    assert.match(app.status.textContent, /сохранить/i);
    app.handlers.pageshow({ persisted: false });
    assert.match(app.status.textContent, /сохранить/i);
    assert.equal(app.frames.length, 0);
  }
  const app = mount({ saved: JSON.stringify(valid) });
  app.blockWrites();
  app.deny();
  assert.equal(app.frames[0].removed, true);
  assert.ok(app.session);
  assert.equal(app.banner.hidden, true);
});

test('analytics_payload_allowlist and one reserved hit', () => {
  const app = mount({
    search: '?utm_source=fixture&utm_source=fixture&utm_medium=browser&utm_campaign=approved&gclid=example&phone=secret&utm_term=private',
    referrer: 'https://example.invalid/path?secret=query#fragment',
  });
  assert.equal(app.searchReads, 0);
  app.accept();
  assert.equal(app.frames.length, 1);
  app.frames[0].load();
  assert.deepEqual(app.calls, [{ target: '*', message: { type: START, attempt: firstAttempt, expiresAt: now + durationMs,
    page: { path: '/', referrerOrigin: 'https://example.invalid', utm: { utm_medium: 'browser', utm_campaign: 'approved' } },
  } }]);
  app.fromFrame(READY, firstAttempt + 1);
  app.fromFrame(READY);
  app.fromFrame(READY);
  assert.deepEqual(app.calls.slice(1), [{ target: '*', message: { type: HIT, attempt: firstAttempt } }]);
  app.fromFrame(SENT);
  assert.equal(app.frames[0].removed, true);
  app.accept();
  assert.equal(app.frames.length, 1);
});

test('a saved allow that could not be verified cannot activate on navigation', () => {
  const app = mount();
  app.blockReadBack();
  app.blockRollback();
  app.accept();
  assert.match(app.status.textContent, /сохран/i);
  assert.equal(app.frames.length, 0);
  assert.ok(app.saved, 'the failed candidate remains in storage');
  const next = mount({ saved: app.saved });
  assert.equal(next.session, undefined);
  assert.equal(next.frames.length, 0);
  assert.equal(next.banner.hidden, false);
});

test('recover an explicit pending withdrawal by removing permission in a new document', () => {
  const saved = JSON.stringify(valid);
  const generic = mount({ saved, savedSession: 'deny' });
  assert.equal(generic.choice, 'allow');
  assert.equal(generic.frames.length, 0);
  assert.match(generic.status.textContent, /проверить/i);

  const pending = mount({ saved, savedSession: 'pending-deny' });
  assert.equal(pending.saved, undefined);
  assert.equal(pending.session, undefined);
  assert.equal(pending.frames.length, 0);
  assert.equal(pending.banner.hidden, false);
});

test('a read failure after saving an allow reports a check failure for this document', () => {
  const app = mount();
  app.accept();
  app.blockReadBack();
  app.frames[0].load();
  assert.equal(app.frames[0].removed, true);
  assert.match(app.status.textContent, /Не удалось проверить/);
  assert.equal(app.choice, 'allow');
  const next = mount({ saved: app.saved });
  assert.equal(next.banner.hidden, true);
  assert.equal(next.frames.length, 1);
});

test('a later explicit allow clears a pending withdrawal and probes at each frame boundary', () => {
  const app = mount({ saved: JSON.stringify(valid), savedSession: 'pending-deny', writeBlocked: true });
  assert.equal(app.session, 'pending-deny');
  assert.equal(app.frames.length, 0);
  app.unblockWrites();
  app.accept();
  assert.equal(app.session, undefined);
  assert.deepEqual(app.writes, ['pending', 'allow', 'allow']);
  assert.equal(app.frames.length, 1);
  app.frames[0].load();
  app.fromFrame(READY);
  assert.deepEqual(app.writes, ['pending', 'allow', 'allow', 'allow', 'allow']);
});

test('production_activation_defaults_off: disabled runtime never creates a frame', () => {
  const app = mount({ saved: JSON.stringify(valid), mode: 'disabled' });
  assert.equal(app.frames.length, 0);
  assert.equal(app.searchReads, 0);
});

function mountFrame({ direct = false } = {}) {
  const messages = [];
  const hits = [];
  let receive;
  let currentTime = now;
  const parent = { postMessage(message, origin) { messages.push([message.type, message.attempt, origin]); } };
  const window = { origin: 'null', parent, top: parent, addEventListener(name, handler) { receive = handler; } };
  if (direct) {
    window.parent = window;
    window.top = window;
  }
  const source = fs.readFileSync(path.join(__dirname, '../../src/scripts/cookie-analytics-frame.js'), 'utf8');
  vm.runInNewContext(source, {
    window,
    URL,
    TextEncoder,
    Date: { now: () => currentTime },
    document: { documentElement: { dataset: { cookieAnalyticsFrame: JSON.stringify({
      origin: ORIGIN, paths: ['/', '/404/'], mode: 'fixture', allowlist, attemptBase,
    }) } } },
    fetch(url, options) { hits.push([url, options.body]); return Promise.resolve(); },
  });
  return {
    messages, hits,
    advance(ms) { currentTime += ms; },
    send(data, { origin = ORIGIN, source = parent } = {}) { receive?.({ origin, source, data }); },
  };
}

test('frame_ignores_unsigned_context_and_bad_messages', async () => {
  const page = { path: '/404/', referrerOrigin: null, utm: { utm_source: 'fixture' } };
  const start = { type: START, attempt: firstAttempt, page, expiresAt: now + durationMs };
  const hit = { type: HIT, attempt: firstAttempt };
  const direct = mountFrame({ direct: true });
  direct.send(start);
  direct.send(hit);
  assert.deepEqual(direct.hits, []);

  const frame = mountFrame();
  frame.send(start, { origin: 'https://other.invalid' });
  frame.send(start, { source: {} });
  frame.send(hit);
  frame.send({ ...start, page: { ...page, path: '/404/?q=private' } });
  frame.send({ ...start, page: { ...page, referrerOrigin: 'https://x.invalid/private' } });
  frame.send({ ...start, page: { ...page, utm: { 'utm_source': 'unknown' } } });
  frame.send({ ...start, page: { ...page, extra: true } });
  frame.send({ ...start, attempt: -1 });
  frame.send({ ...start, attempt: 1 });
  frame.send({ ...start, attempt: firstAttempt + 512 });
  frame.send({ ...start, expiresAt: now });
  assert.deepEqual(frame.messages, []);
  frame.send(start);
  assert.deepEqual(frame.messages, [[READY, firstAttempt, ORIGIN]]);
  frame.send({ ...start, attempt: firstAttempt + 1 });
  frame.send({ ...hit, attempt: firstAttempt + 1 });
  frame.send({ ...hit, extra: 'rejected' });
  assert.deepEqual(frame.hits, []);
  frame.send(hit);
  frame.send(hit);
  assert.deepEqual(frame.hits, [[`${ORIGIN}/js/cookie-analytics-frame.html`, JSON.stringify(page)]]);
  await Promise.resolve();
  assert.deepEqual(frame.messages, [[READY, firstAttempt, ORIGIN], [SENT, firstAttempt, ORIGIN]]);

  const expired = mountFrame();
  expired.send(start);
  expired.advance(durationMs);
  expired.send(hit);
  assert.deepEqual(expired.hits, []);
  assert.deepEqual(expired.messages, [[READY, firstAttempt, ORIGIN], ['zvenfit:analytics:error', firstAttempt, ORIGIN]]);
});
