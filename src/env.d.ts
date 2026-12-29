// Build-time variables read by the layout and the /js/*-config.js endpoints.
// They come from the shell environment or from .env / .env.<mode> files that
// Astro loads for the selected --mode (see docs/astro-migration.md, section 6).
interface ImportMetaEnv {
  readonly LEAD_API_URL?: string;
  readonly SCHEDULE_API_URL?: string;
  readonly TRAFFIC_API_URL?: string;
  readonly ASSET_VERSION?: string;
  readonly Y_MAPS_API_KEY?: string;
  readonly YANDEX_METRIKA_ID?: string;
  readonly COOKIE_ANALYTICS_MODE?: string;
  readonly COOKIE_FIXTURE_ORIGIN?: string;
  readonly COOKIE_CONSENT_VERSION?: string;
  readonly COOKIE_CONSENT_TTL_DAYS?: string;
  readonly COOKIE_METRIKA_PRODUCTION_ID?: string;
  readonly COOKIE_METRIKA_STAGING_ID?: string;
  readonly COOKIE_CONSENT_APPROVED_TEXT?: string;
  readonly COOKIE_ANALYTICS_OPERATOR_APPROVAL?: string;
  readonly COOKIE_ANALYTICS_STAGING_EVIDENCE?: string;
  readonly COOKIE_ANALYTICS_UTM_ALLOWLIST?: string;
}
