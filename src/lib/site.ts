// Site-wide constants shared by the layout, components and endpoints.
// The bucket addresses stay exactly as the legacy pages reference them until
// release B moves the vendor files into the repository.

import frameRuntimeSource from '../scripts/cookie-analytics-frame.js?raw';
import consentRuntimeSource from '../scripts/cookie-consent.js?raw';

export const SITE_URL = 'https://zvenfit.ru';
export const ASSETS_CDN_BASE = 'https://storage.yandexcloud.net/zvenfit/v2';
// `data-wf-site` of the Webflow export; the runtime and its interactions read it.
export const WEBFLOW_SITE_ID = '697f30b67cb029a39716bd07';

export type BuildMode = 'production' | 'staging' | 'development';

export function buildMode(): BuildMode {
  const mode = import.meta.env.MODE;
  if (mode === 'production' || mode === 'staging' || mode === 'development') {
    return mode;
  }
  throw new Error(`Unknown build mode "${mode}": use --mode production|staging|development`);
}

// Legacy build-static.cjs used ASSET_VERSION "2" when the variable was unset.
export function assetVersion(): string {
  return import.meta.env.ASSET_VERSION?.trim() || '2';
}

export function webflowRuntimeUrl(): string {
  return `${ASSETS_CDN_BASE}/js/webflow.js?v=${assetVersion()}`;
}

// Page path in the convention of the legacy build, which the content configs
// are keyed by (src/data/maps.config.json `pageSets`, structured data): Astro
// reports the 404 page as "/404/" while the legacy key is "/404.html".
export function pagePathFromUrl(url: URL): string {
  return url.pathname === '/404/' || url.pathname === '/404' ? '/404.html' : url.pathname;
}

const draftCookiePrompt =
  'Разрешите использовать cookie и похожие технологии для статистики посещений и определения источников перехода?';
const productionCounters = ['107738850', '111578297'];
const utmKeys = ['utm_source', 'utm_medium', 'utm_campaign'] as const;

export async function cookieConsentConfig() {
  const build = buildMode();
  const env = import.meta.env;
  const mode = env.COOKIE_ANALYTICS_MODE || (build === 'production' ? 'disabled' : 'fixture');
  if (
    !['disabled', 'fixture', 'metrika'].includes(mode) ||
    (mode === 'fixture' && build === 'production') ||
    (mode === 'metrika' && build === 'development')
  ) {
    throw new Error(`Invalid cookie analytics profile for ${build}`);
  }
  const origin =
    build === 'production'
      ? SITE_URL
      : build === 'staging'
        ? 'https://staging.zvenfit.ru'
        : env.COOKIE_FIXTURE_ORIGIN || 'http://localhost:4173';
  if (build === 'development' && !/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]{1,5}$/.test(origin)) {
    throw new Error('Cookie fixture requires a loopback origin and an explicit port');
  }
  const real = mode === 'metrika';
  const configuredVersion = env.COOKIE_CONSENT_VERSION?.trim() || (real ? '' : 'fixture-v1');
  const version = `${mode}:${configuredVersion}`;
  const durationDays = Number(env.COOKIE_CONSENT_TTL_DAYS || (real ? '' : '30'));
  const durationMs = durationDays * 86_400_000;
  const productionId = env.COOKIE_METRIKA_PRODUCTION_ID;
  const stagingId = env.COOKIE_METRIKA_STAGING_ID;
  const counterId = real ? (build === 'production' ? productionId : stagingId) : undefined;
  const prompt = build === 'production' && real ? env.COOKIE_CONSENT_APPROVED_TEXT?.trim() : draftCookiePrompt;
  if (
    !/^[a-zA-Z0-9._-]{1,64}$/.test(configuredVersion) ||
    !Number.isSafeInteger(durationDays) ||
    durationDays <= 0 ||
    !Number.isSafeInteger(durationMs)
  ) {
    throw new Error('Invalid cookie decision version or duration');
  }
  if (
    real &&
    (!counterId ||
      !/^[1-9][0-9]{0,11}$/.test(counterId) ||
      (build === 'staging' && (!productionId || !/^[1-9][0-9]{0,11}$/.test(productionId))) ||
      stagingId === productionId ||
      (build === 'staging' && productionCounters.includes(counterId)))
  ) {
    throw new Error('Cookie analytics requires an isolated counter for this environment');
  }
  if (
    real &&
    build === 'production' &&
    (!prompt || !env.COOKIE_ANALYTICS_OPERATOR_APPROVAL?.trim() || !env.COOKIE_ANALYTICS_STAGING_EVIDENCE?.trim())
  ) {
    throw new Error('Production cookie analytics requires the approved text, operator approval and staging evidence');
  }
  const allowlist = {
    utm_source: mode === 'fixture' ? ['fixture'] : [],
    utm_medium: mode === 'fixture' ? ['browser'] : [],
    utm_campaign: mode === 'fixture' ? ['approved'] : [],
  };
  if (real && env.COOKIE_ANALYTICS_UTM_ALLOWLIST) {
    const approved: unknown = JSON.parse(env.COOKIE_ANALYTICS_UTM_ALLOWLIST);
    if (
      !approved ||
      typeof approved !== 'object' ||
      Array.isArray(approved) ||
      Object.keys(approved).some(key => !utmKeys.some(allowed => allowed === key))
    ) {
      throw new Error('Invalid cookie analytics UTM allowlist');
    }
    for (const key of utmKeys) {
      const record = approved as Record<string, unknown>;
      const values = record[key];
      if (values === undefined) {
        continue;
      }
      if (!Array.isArray(values) || !values.every(value => typeof value === 'string' && /^[ -~]{1,64}$/.test(value))) {
        throw new Error('Invalid cookie analytics UTM allowlist value');
      }
      allowlist[key] = values;
    }
  }

  // Root-path, JS-accessible names from the legacy integration and vendor documentation.
  const cookies = [
    'zvenfit_attr',
    '_ym_metrika_enabled',
    '_ym_isad',
    '_ym_uid',
    '_ym_fa',
    '_ym_d',
    '_ym_ucs',
    '_ym_debug',
    '_ym_hostIndex',
    '_ym_sup_debug',
    '_tmr_lvid',
    '_tmr_lvidTS',
  ];
  if (build === 'production') {
    cookies.push(...productionCounters.map(id => `_ym_visorc_${id}`));
  }
  if (counterId && !productionCounters.includes(counterId)) {
    cookies.push(`_ym_visorc_${counterId}`);
  }

  // The upper bits identify the parent/frame build configuration. The lower nine
  // remain the monotonic generation, with no profile information added to messages.
  const settings = JSON.stringify([assetVersion(), mode, origin, version, durationMs, prompt, allowlist, counterId]);
  const input = new TextEncoder().encode(settings + consentRuntimeSource + frameRuntimeSource);
  const fingerprint = new DataView(await crypto.subtle.digest('SHA-256', input));
  const buildBits = fingerprint.getUint32(0) * 4096 + (fingerprint.getUint16(4) >>> 4);
  const attemptBase = (buildBits || 1) * 512;

  return { mode, origin, version, durationMs, prompt, allowlist, counterId, cookies, attemptBase };
}
