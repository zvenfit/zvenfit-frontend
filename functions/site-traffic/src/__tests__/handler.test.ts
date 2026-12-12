import assert from 'node:assert/strict';
import test from 'node:test';

import { handler } from '../handler';

function event(overrides: Record<string, unknown> = {}) {
  return {
    httpMethod: 'POST',
    headers: {
      origin: 'https://zvenfit.ru',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
    },
    body: JSON.stringify({
      page_view_id: '9a1a608f-110d-47ac-a260-32029540dbe9',
      url: 'https://zvenfit.ru/raspisanie/?utm_source=test',
      referrer: 'https://yandex.ru/search/?text=zvenfit',
      webdriver: false,
    }),
    requestContext: { identity: { sourceIp: '203.0.113.7' } },
    ...overrides,
  };
}

test('rejects untrusted origins before parsing or logging', async () => {
  process.env.ALLOWED_ORIGINS = 'https://zvenfit.ru';

  const result = await handler(event({ headers: { origin: 'https://evil.example' } }));

  assert.equal(result.statusCode, 403);
  assert.equal(result.headers['Access-Control-Allow-Origin'], undefined);
});

test('supports preflight and rejects unsupported methods', async () => {
  process.env.ALLOWED_ORIGINS = 'https://zvenfit.ru';

  assert.equal((await handler(event({ httpMethod: 'OPTIONS', body: null }))).statusCode, 204);
  assert.equal((await handler(event({ httpMethod: 'GET', body: null }))).statusCode, 405);
});
