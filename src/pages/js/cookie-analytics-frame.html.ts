import { canonicalPagePaths } from '../../lib/page-routes';
import { cookieConsentConfig } from '../../lib/site';
import frameRuntime from '../../scripts/cookie-analytics-frame.js?url';

import type { APIRoute } from 'astro';

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export const GET: APIRoute = async () => {
  const { mode, origin, allowlist, counterId, attemptBase } = await cookieConsentConfig();
  const settings =
    mode === 'disabled'
      ? { mode }
      : {
          mode,
          origin,
          allowlist,
          counterId,
          attemptBase,
          paths: await canonicalPagePaths(),
        };
  const provider = mode === 'metrika' ? 'https://mc.yandex.ru' : '';
  const script = mode === 'disabled' ? '' : `<script src="${frameRuntime}" defer></script>`;
  const csp = `default-src 'none'; script-src ${origin} ${provider}; connect-src ${provider || origin}; img-src ${provider || "'none'"}; base-uri 'none'; form-action 'none'`;

  return new Response(
    `<!doctype html><html lang="ru" data-cookie-analytics-frame="${escapeAttribute(JSON.stringify(settings))}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex, nofollow"><meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}"><title>Изолированная статистика посещений</title>${script}</head><body></body></html>`,
    {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    },
  );
};
