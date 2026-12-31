'use strict';

// Content contract of the built site (dist/). Runs after `npm run build` in the
// quality job and in the deploy before the first upload, always against the
// whole site. The mode is detected from robots.txt: staging is byte-exact
// "Disallow: /", everything else is production-like.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { parse } = require('parse5');

const { endpointFilesFromAstro, expectedRoutesFromAstro, readProfile } = require('./check-routes.cjs');
const { serviceZoneHeadingErrors } = require('./lib/service-zone-headings.cjs');
const { builtSiteStylesheets, mediaRangeQueries, minifySiteCss } = require('./lib/site-css.cjs');
const { trainerSeoErrors } = require('./lib/trainer-seo.cjs');

const rootDir = path.join(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const stylesDir = path.join(rootDir, 'src', 'styles');
const vendorDir = path.join(rootDir, 'src', 'vendor');
const SOURCES = Object.freeze({
  publicDir: path.join(rootDir, 'public'),
  pagesDir: path.join(rootDir, 'src', 'pages'),
  contentDir: path.join(rootDir, 'src', 'content'),
});
const cdnWebflowPrefix = 'https://storage.yandexcloud.net/zvenfit/v2/js/webflow.js?v=';
const FRAME = 'js/cookie-analytics-frame.html';
const STAGING_ROBOTS = 'User-agent: *\nDisallow: /\n';
const HASH = '[A-Za-z0-9_-]+';
const WEBFLOW_PAGE_ID_PATTERN = /^[0-9a-f]{24}$/;
const MIN_W_NODE_CSS_COVERAGE = 0.9;
// Licence texts of the vendored code in src/vendor. MIT asks for the notice in
// every copy and the minified imask carries no banner, so the build serves the
// text where the legacy site did: /js/vendor/<name> (src/pages/js/vendor/).
const VENDOR_LICENCES = ['imask-7.6.1.LICENSE.txt'];
// Trainer pages come from one template and the `trainers` collection. Only the
// site stylesheet styles them: the grid by the #w-node-…-<suffix> rules of the
// entry's wfPage, the two photos by .photo_coach.<photoClass> and
// .photo_coach_mini.<photoClass>. There is no fallback by class, and the photo
// rules without a modifier carry the photos of the page listed below, so an
// entry with a new wfPage or a mistyped photoClass builds without an error and
// renders a broken grid and another trainer's photo.
const TRAINER_ROUTE = /^trenery\/(trener-[a-z0-9-]+)\/index\.html$/;
const TRAINER_PHOTO_BLOCKS = ['photo_coach', 'photo_coach_mini'];
const BASE_PHOTO_TRAINERS = ['trener-efim'];

function walkFiles(dir, predicate, files = [], base = dir) {
  if (!fs.existsSync(dir)) {
    return files;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, files, base);
    } else if (entry.isFile() && predicate(entry.name)) {
      files.push(path.relative(base, fullPath).split(path.sep).join('/'));
    }
  }
  return files.sort();
}

function hashedAsset(name) {
  const [stem, extension] = [name.replace(/\.[a-z]+$/, ''), name.match(/\.([a-z]+)$/)[1]];
  return new RegExp(`/_astro/${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.${HASH}\\.${extension}`);
}

function extractAttribute(source, attributeName) {
  const match = source.match(new RegExp(`\\b${attributeName}=(['"])(.*?)\\1`, 'i'));
  return match?.[2] || null;
}

function extractIds(source) {
  return Array.from(source.matchAll(/\bid=(['"])(.*?)\1/gi), match => match[2]);
}

// Ported from the retired check-webflow-layout.cjs: the Webflow runtime and the
// grid CSS depend on a valid data-wf-page id and on the generated w-node ids.
function analyzeWebflowPage({ cssSource, minCoverage = MIN_W_NODE_CSS_COVERAGE, relativePath, sourceHtml }) {
  const errors = [];
  const pageId = extractAttribute(sourceHtml, 'data-wf-page');
  const ids = extractIds(sourceHtml);
  const wNodeIds = ids.filter(id => id.startsWith('w-node-'));
  const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];

  if (pageId && !WEBFLOW_PAGE_ID_PATTERN.test(pageId)) {
    errors.push(`${relativePath}: data-wf-page must be a 24-character lowercase hex id, got "${pageId}"`);
  }
  if (wNodeIds.length > 0 && !pageId) {
    errors.push(`${relativePath}: contains w-node ids but has no data-wf-page`);
  }
  if (duplicateIds.length > 0) {
    errors.push(`${relativePath}: contains duplicate ids: ${duplicateIds.join(', ')}`);
  }
  const matchedWNodeIds = wNodeIds.filter(id => cssSource.includes(`#${id}`));
  const coverage = wNodeIds.length === 0 ? 1 : matchedWNodeIds.length / wNodeIds.length;
  if (wNodeIds.length > 0 && coverage < minCoverage) {
    const missingIds = wNodeIds.filter(id => !cssSource.includes(`#${id}`));
    errors.push(
      `${relativePath}: Webflow CSS covers only ${matchedWNodeIds.length}/${wNodeIds.length} w-node ids; ` +
        `missing ${missingIds.slice(0, 5).join(', ')}${missingIds.length > 5 ? ', ...' : ''}`,
    );
  }
  return { coverage, errors, matchedWNodeCount: matchedWNodeIds.length, pageId, wNodeCount: wNodeIds.length };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A rule for exactly this selector (alone or in a selector list) that sets the property.
function hasDeclaration(cssSource, selector, property) {
  return new RegExp(`(?:^|[\\s,}])${escapeRegExp(selector)}\\s*(?:,[^{}]*)?\\{[^{}]*\\b${escapeRegExp(property)}\\s*:`).test(cssSource);
}

function analyzeTrainerPage({ cssSource, relativePath, slug, sourceHtml }) {
  const errors = [];
  const wNodeIds = extractIds(sourceHtml).filter(id => id.startsWith('w-node-'));
  const withoutRule = wNodeIds.filter(id => !new RegExp(`#${escapeRegExp(id)}(?![0-9A-Za-z_-])`).test(cssSource));
  if (withoutRule.length > 0) {
    errors.push(
      `${relativePath}: zvenfit.webflow.css has no rule for ${withoutRule.length} of ${wNodeIds.length} w-node ids (${withoutRule.join(', ')}); ` +
        'a trainer page is laid out only by the ids of its wfPage, so the entry needs the wfPage of an existing page with the same layout or its own rules',
    );
  }
  for (const block of TRAINER_PHOTO_BLOCKS) {
    for (const match of sourceHtml.matchAll(new RegExp(`class="${block}((?: [^" ]+)*)"`, 'g'))) {
      const modifiers = match[1].split(' ').filter(Boolean);
      if (modifiers.length === 0 && !BASE_PHOTO_TRAINERS.includes(slug)) {
        errors.push(`${relativePath}: .${block} has no photo class and shows the base photo, which belongs to ${BASE_PHOTO_TRAINERS.join(', ')}; set photoClass in the entry`);
      }
      for (const modifier of modifiers.filter(name => !hasDeclaration(cssSource, `.${block}.${name}`, 'background-image'))) {
        errors.push(
          `${relativePath}: zvenfit.webflow.css has no .${block}.${modifier} rule with a background-image; ` +
            `the block shows the base photo, which belongs to ${BASE_PHOTO_TRAINERS.join(', ')}`,
        );
      }
    }
  }
  return { errors, wNodeCount: wNodeIds.length };
}

function detectMode(dist) {
  const robots = path.join(dist, 'robots.txt');
  return fs.existsSync(robots) && fs.readFileSync(robots, 'utf8') === STAGING_ROBOTS ? 'staging' : 'production';
}

function findElements(node, matches) {
  const result = matches(node) ? [node] : [];
  return result.concat((node.childNodes ?? []).flatMap(child => findElements(child, matches)));
}

function attributeValue(node, name) {
  return node.attrs?.find(attribute => attribute.name === name)?.value;
}

function readCookieConfig(document, attribute) {
  const nodes = findElements(document, node => attributeValue(node, attribute) !== undefined);
  if (nodes.length !== 1) return null;
  try {
    return JSON.parse(attributeValue(nodes[0], attribute));
  } catch {
    return null;
  }
}

function hasReferrerPolicy(document, policy) {
  const metas = findElements(document, node => node.tagName === 'meta' && attributeValue(node, 'name')?.toLowerCase() === 'referrer');
  return metas.length === 1 && attributeValue(metas[0], 'content') === policy;
}

function canonicalCookiePath(route) {
  return `/${route.replace(/index\.html$/, '')}`;
}

function checkTrafficScripts(route, document, errors) {
  const scripts = findElements(document, node => node.tagName === 'script' &&
    /traffic-(?:config|beacon)\./i.test(attributeValue(node, 'src') || ''));
  if (route === '404.html' || route === FRAME) {
    if (scripts.length) errors.push(`${route} must not emit technical page views`);
    return;
  }
  const [config, beacon] = scripts;
  if (scripts.length !== 2 || attributeValue(config, 'src') !== '/js/traffic-config.js' ||
      !/^\/_astro\/traffic-beacon\.[\w-]+\.js$/.test(attributeValue(beacon, 'src')) ||
      scripts.some(node => attributeValue(node, 'defer') === undefined || attributeValue(node, 'async') !== undefined)) {
    errors.push(`${route} must load one deferred traffic config followed by one deferred traffic beacon`);
  }
}

function built_routes_have_no_eager_trackers(route, html, frame, errors) {
  if (/(?:googletagmanager\.com|google-analytics\.com|top(?:-fwz\d+)?\.mail\.ru|mc\.yandex\.ru|api-maps\.yandex\.ru|fonts\.bunny\.net|fontsource\/fonts|\/js\/maps-config\.js|\/_astro\/(?:analytics|utm-attribution|yandex-map)\.|<iframe\b|<noscript\b|cookie-analytics-frame\.)/i.test(html)) {
    errors.push(`${route} contains an eager analytics, map or font resource`);
  }
  const scripts = [...html.matchAll(/<script\b[^>]*>/gi)].filter(match => hashedAsset('cookie-consent.js').test(match[0]));
  const document = parse(html, { scriptingEnabled: false });
  checkTrafficScripts(route, document, errors);
  if (!hasReferrerPolicy(document, 'strict-origin')) {
    errors.push(`${route} must have exactly one strict-origin referrer policy`);
  }
  if (route === '404.html') {
    if (scripts.length || html.includes('data-cookie-consent')) errors.push('404.html must not load cookie settings');
    return;
  }
  if (scripts.length !== 1 || !/\bdefer\b/.test(scripts[0][0])) {
    errors.push(`${route} must have one deferred cookie settings script`);
  }
  const config = readCookieConfig(document, 'data-cookie-consent');
  if (findElements(document, node => attributeValue(node, 'data-cookie-settings') !== undefined).length > 0) {
    errors.push(`${route} has a legacy cookie settings control`);
  }
  if (!config || config.mode !== frame?.mode || config.path !== canonicalCookiePath(route) ||
      config.path.length > 250 || Object.hasOwn(config, 'counterId') ||
      (config.mode !== 'disabled' && (config.attemptBase !== frame.attemptBase || !config.version?.startsWith(`${config.mode}:`)))) {
    errors.push(`${route} has an invalid cookie consent profile or page path`);
  }
}

function checkFrame(dist, pages, mode, errors, expected = process.env.COOKIE_ANALYTICS_MODE ||
  (mode === 'staging' || process.env.NODE_ENV === 'development' ? 'fixture' : 'disabled')) {
  const pathname = path.join(dist, FRAME);
  if (!fs.existsSync(pathname)) {
    errors.push(`${FRAME} is missing`);
    return null;
  }
  const html = fs.readFileSync(pathname, 'utf8');
  const document = parse(html, { scriptingEnabled: false });
  checkTrafficScripts(FRAME, document, errors);
  const settings = readCookieConfig(document, 'data-cookie-analytics-frame');
  if (!hasReferrerPolicy(document, 'no-referrer') ||
      !/<meta name="robots" content="noindex, nofollow">/i.test(html) || !settings ||
      !['disabled', 'fixture', 'metrika'].includes(settings.mode)) {
    errors.push(`${FRAME} has an invalid analytics boundary`);
    return settings;
  }
  if (mode === 'staging' && (html.includes('107738850') || html.includes('111578297') || settings.counterId === process.env.COOKIE_METRIKA_PRODUCTION_ID && settings.counterId)) {
    errors.push(`${FRAME} contains a production counter ID on staging`);
  }
  const script = html.match(/<script\b[^>]*src="([^"]+)"/i)?.[1];
  if (settings.mode === 'disabled' ? script || Object.hasOwn(settings, 'counterId') :
      !script || !hashedAsset('cookie-analytics-frame.js').test(script) ||
      !Number.isSafeInteger(settings.attemptBase) || settings.attemptBase < 512 || settings.attemptBase % 512 !== 0 ||
      !Array.isArray(settings.paths) || JSON.stringify(settings.paths.toSorted()) !== JSON.stringify(pages.filter(route => route !== '404.html').map(canonicalCookiePath).toSorted())) {
    errors.push(`${FRAME} has an invalid runtime or route allowlist`);
  }
  if (settings.mode === 'fixture' && Object.hasOwn(settings, 'counterId') ||
      settings.mode === 'metrika' && !/^[1-9][0-9]{0,11}$/.test(settings.counterId)) {
    errors.push(`${FRAME} has an invalid counter profile`);
  }
  if (settings.mode !== expected) {
    errors.push(`${FRAME} must use the ${expected} analytics profile`);
  }
  if (settings.mode === 'metrika') {
    const counterId = mode === 'staging' ? process.env.COOKIE_METRIKA_STAGING_ID : process.env.COOKIE_METRIKA_PRODUCTION_ID;
    if (settings.counterId !== counterId) {
      errors.push(`${FRAME} does not use the configured ${mode} counter`);
    }
  }
  return settings;
}

function checkPage(route, html, { frame, siteCss, errors }) {
  if (html.includes('src="/js/webflow.js')) {
    errors.push(`${route} still references local webflow.js`);
  }
  if (!html.includes(`src="${cdnWebflowPrefix}`)) {
    errors.push(`${route} is missing the versioned CDN webflow.js`);
  }
  if (/data-astro-cid-|astro-island/.test(html)) {
    errors.push(`${route} leaks Astro scoping attributes or islands into the markup`);
  }
  if (/\/js\/[a-z]+-config\.js\?v=/.test(html)) {
    errors.push(`${route} versions a runtime config with ?v=; configs are served with no-cache`);
  }
  built_routes_have_no_eager_trackers(route, html, frame, errors);
  errors.push(...serviceZoneHeadingErrors(route, html));
  // Trainer pages are checked id by id; the coverage threshold is for the exported Webflow pages.
  const trainer = route.match(TRAINER_ROUTE);
  errors.push(...analyzeWebflowPage({ cssSource: siteCss, minCoverage: trainer ? 0 : MIN_W_NODE_CSS_COVERAGE, relativePath: route, sourceHtml: html }).errors);
  if (trainer) {
    errors.push(...analyzeTrainerPage({ cssSource: siteCss, relativePath: route, slug: trainer[1], sourceHtml: html }).errors);
  }
}

// The built site stylesheet must be the clean-css output of its source, the
// same bytes as the legacy build. A second guard names the failure that
// matters to visitors: range media queries are ignored by Safari before 16.4
// and Chrome before 104, which switches the whole responsive layout off.
function checkStylesheets(dist, siteCss, errors) {
  const assetsDir = path.join(dist, '_astro');
  const built = builtSiteStylesheets(assetsDir);
  if (built.length !== 1) {
    errors.push(`expected exactly one built site stylesheet in _astro/, found ${built.length}`);
  } else if (fs.readFileSync(path.join(assetsDir, built[0]), 'utf8') !== minifySiteCss(siteCss)) {
    errors.push(`${built[0]} must be the clean-css level 2 output of src/styles/zvenfit.webflow.css, as in the legacy build`);
  }
  for (const name of walkFiles(assetsDir, file => file.endsWith('.css'))) {
    const ranges = mediaRangeQueries(fs.readFileSync(path.join(assetsDir, name), 'utf8'));
    if (ranges.length > 0) {
      errors.push(`_astro/${name} uses media query range syntax (${ranges[0]}), which Safari before 16.4 and Chrome before 104 ignore`);
    }
  }
}

function checkVendorLicences(dist, errors) {
  for (const name of VENDOR_LICENCES) {
    const source = path.join(vendorDir, name);
    const served = path.join(dist, 'js', 'vendor', name);
    if (!fs.existsSync(source)) {
      errors.push(`src/vendor/${name} is missing: vendored code keeps its licence text next to it`);
    } else if (!fs.existsSync(served)) {
      errors.push(`js/vendor/${name} is missing: the licence text of vendored code must be served with the site`);
    } else if (!fs.readFileSync(served).equals(fs.readFileSync(source))) {
      errors.push(`js/vendor/${name} must carry the bytes of src/vendor/${name}`);
    }
  }
}

function checkLeadForm(dist, errors) {
  const leadFormHtml = fs.readFileSync(path.join(dist, 'forma-dlya-zayavki', 'index.html'), 'utf8');
  if (!leadFormHtml.includes('method="post"')) {
    errors.push('lead form must use method="post"');
  }
  if (!leadFormHtml.includes('<select id="service"') || leadFormHtml.includes('custom-select')) {
    errors.push('lead form must use the native service select');
  }
  if (!leadFormHtml.includes('role="alert"') || !leadFormHtml.includes('aria-live="assertive"')) {
    errors.push('lead form error feedback must be announced to assistive technology');
  }
}

function checkClubCard(dist, errors) {
  const clubCardPath = path.join(dist, 'klubnaya-karta', 'index.html');
  if (!fs.existsSync(clubCardPath)) {
    errors.push('club card page is missing');
    return;
  }
  const clubCardHtml = fs.readFileSync(clubCardPath, 'utf8');
  const relativeHtmlLink = clubCardHtml.match(/href="(?!https?:|\/|#|mailto:|tel:)([^"]+\.html(?:#[^"]*)?)"/i);
  const clubCardCtaCount = (clubCardHtml.match(/href="\/forma-dlya-zayavki\/"/g) || []).length;
  if (relativeHtmlLink) {
    errors.push(`club card page contains a relative Webflow link: ${relativeHtmlLink[1]}`);
  }
  if (!clubCardHtml.includes('<link rel="canonical" href="https://zvenfit.ru/klubnaya-karta/">')) {
    errors.push('club card page canonical URL is missing');
  }
  if (!hashedAsset('klubnaya-karta.v1.css').test(clubCardHtml)) {
    errors.push('club card page-scoped stylesheet is missing its hashed asset');
  }
  const document = parse(clubCardHtml);
  const mapRegions = findElements(document, node => attributeValue(node, 'data-map-set') === 'chekhova');
  const mapsLinks = findElements(document, node => {
    if (node.tagName !== 'a') return false;
    const url = URL.parse(attributeValue(node, 'href') ?? '');
    return url?.origin === 'https://yandex.ru' && url.pathname.startsWith('/maps/') && !url.username && !url.password;
  });
  if (mapRegions.length === 0 || mapsLinks.length === 0) {
    errors.push('club card page map must show the club address and a static Maps link');
  }
  if (clubCardCtaCount < 8) {
    errors.push(`club card page exposes only ${clubCardCtaCount} lead CTA(s)`);
  }
  if (!clubCardHtml.includes('<main id="main-content" tabindex="-1">')) {
    errors.push('club card skip-link target must accept keyboard focus');
  }
  if ((clubCardHtml.match(/href="#contacts"/g) || []).length < 2 || clubCardHtml.includes('href="#contact"')) {
    errors.push('club card navigation must use the shared visible contacts anchor');
  }
  const clubCardCss = fs.readFileSync(path.join(stylesDir, 'klubnaya-karta.v1.css'), 'utf8');
  if (!clubCardCss.includes('html[data-zvenfit-page="club-card"]')) {
    errors.push('club card stylesheet is not scoped to its page marker');
  }
}

function homeHeadings(node) {
  const headings = node.tagName === 'h1' ? [node] : [];
  return headings.concat((node.childNodes ?? []).flatMap(homeHeadings));
}

function nodeText(node) {
  return node.nodeName === '#text' ? node.value : (node.childNodes ?? []).map(nodeText).join('');
}

function checkFullSite(dist, errors) {
  const required = ['forma-dlya-zayavki/index.html', 'trenazhernyj-zal/index.html', 'index.html', 'gruppovye-trenirovki/index.html', 'trenazhernyj-zal/mini-gruppy/index.html'];
  const missing = required.filter(page => !fs.existsSync(path.join(dist, page)));
  if (missing.length > 0) {
    errors.push(`full-site checks need ${missing.join(', ')}`);
    return;
  }
  checkLeadForm(dist, errors);
  for (const route of ['forma-dlya-zayavki/index.html', 'raspisanie/index.html']) {
    const fullPath = path.join(dist, route);
    if (fs.existsSync(fullPath) && !fs.readFileSync(fullPath, 'utf8').includes('href="tel:')) {
      errors.push(`${route} has no static telephone contact`);
    }
  }
  checkClubCard(dist, errors);
  const gymHtml = fs.readFileSync(path.join(dist, 'trenazhernyj-zal', 'index.html'), 'utf8');
  const selfTrainingEntry = gymHtml.match(/<h3 class="text-block">Самостоятельно<\/h3>[\s\S]*?<a href="([^"]+)"/);
  if (selfTrainingEntry?.[1] !== '/klubnaya-karta/') {
    errors.push('gym self-training card must link to the club card page');
  }
  const homeHtml = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const headings = homeHeadings(parse(homeHtml));
  if (headings.length !== 1 || !/фитнес-клуб[\s\S]*звенигород/iu.test(nodeText(headings[0]))) {
    errors.push('home page must have one h1 describing the fitness club and its city');
  }
  if (!homeHtml.includes('https://zvenfit.ru/images/zvenfit-logo.svg')) {
    errors.push('Organization JSON-LD does not reference the dedicated logo');
  }
  for (const [page, marker] of [
    ['gruppovye-trenirovki/index.html', 'group-fitness'],
    ['trenazhernyj-zal/mini-gruppy/index.html', 'mini-groups'],
  ]) {
    if (!fs.readFileSync(path.join(dist, page), 'utf8').includes(`data-zvenfit-page="${marker}"`)) {
      errors.push(`${page} must carry the semantic page marker ${marker}`);
    }
  }
}

// A file in public/ with the path of a route wins over the route: Astro 7.4
// skips the page or the endpoint with a warning, ships the public file and
// exits with code 0, and the route count stays the same. A legacy page kept by
// mistake when a merge of main reports "deleted by us" would be served as it
// is. Pages, the trainer pages of the collection and endpoints are all routes.
function publicFilesShadowingRoutes({ publicDir, pagesDir, contentDir } = SOURCES) {
  const routes = new Set([...expectedRoutesFromAstro(pagesDir, contentDir), ...endpointFilesFromAstro(pagesDir)]);
  return walkFiles(publicDir, () => true).filter(file => routes.has(file));
}

function checkBuild({ dist = distDir, sources = SOURCES } = {}) {
  const errors = [];
  const pages = walkFiles(dist, name => name.endsWith('.html')).filter(file => file !== FRAME);
  if (pages.length === 0) {
    throw new Error('check-build: dist has no HTML pages');
  }
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    throw new Error('check-build: dist/index.html is missing');
  }
  if (fs.existsSync(path.join(dist, 'js', 'webflow.js'))) {
    errors.push('dist/js/webflow.js must be served from the assets CDN');
  }

  const mapsConfigPath = path.join(dist, 'js', 'maps-config.js');
  if (!fs.existsSync(mapsConfigPath)) {
    errors.push('dist/js/maps-config.js is missing');
  } else {
    const mapsConfigSource = fs.readFileSync(mapsConfigPath, 'utf8');
    if (mapsConfigSource.includes('__ZVENFIT_MAPS_JSON__')) {
      errors.push('maps-config.js still contains its build placeholder');
    }
    const mapsSandbox = { window: {} };
    vm.runInNewContext(mapsConfigSource, mapsSandbox, { filename: mapsConfigPath });
    if (!mapsSandbox.window.ZVENFIT_MAPS?.sets || !mapsSandbox.window.ZVENFIT_MAPS?.locations) {
      errors.push('maps-config.js does not expose the expected runtime config');
    }
  }
  for (const [file, placeholder] of [
    ['js/traffic-config.js', '__TRAFFIC_API_URL__'],
    ['js/lead-config.js', '__LEAD_API_URL__'],
    ['js/schedule-config.js', '__SCHEDULE_API_URL__'],
  ]) {
    const source = fs.existsSync(path.join(dist, file)) ? fs.readFileSync(path.join(dist, file), 'utf8') : '';
    if (!source || source.includes(placeholder) || !/window\.ZVENFIT_[A-Z_]+ = '.+';/.test(source)) {
      errors.push(`${file} is missing or has no runtime value`);
    }
  }

  const mode = detectMode(dist);
  const frame = checkFrame(dist, pages, mode, errors);
  const siteCss = fs.readFileSync(path.join(stylesDir, 'zvenfit.webflow.css'), 'utf8');
  for (const route of pages) {
    checkPage(route, fs.readFileSync(path.join(dist, route), 'utf8'), { frame, siteCss, errors });
  }

  errors.push(...trainerSeoErrors(dist, sources.contentDir));
  checkStylesheets(dist, siteCss, errors);
  checkVendorLicences(dist, errors);

  const logoPath = path.join(dist, 'images', 'zvenfit-logo.svg');
  if (!fs.existsSync(logoPath)) {
    errors.push('organization logo asset is missing');
  } else {
    const logoSource = fs.readFileSync(logoPath, 'utf8');
    if (!logoSource.includes('width="512"') || !logoSource.includes('height="512"')) {
      errors.push('organization logo must expose 512x512 dimensions');
    }
  }

  if (!siteCss.includes('appearance: none;') || !siteCss.includes("stroke='%23fff'")) {
    errors.push('native lead-form select must use the branded SVG chevron');
  }
  const reducedMotionBlock = siteCss.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  if (!reducedMotionBlock?.[1].includes('.grain-overlay') || !reducedMotionBlock[1].includes('background-image: none')) {
    errors.push('reduced motion must disable the animated grain background');
  }
  if (!/html\[data-zvenfit-page="group-fitness"\] #reviews/.test(siteCss) || /html\[data-wf-page=[^\]]+\] #reviews/.test(siteCss)) {
    errors.push('review visibility must be scoped by the semantic page marker, not a Webflow page id');
  }

  checkFullSite(dist, errors);
  const shadowing = publicFilesShadowingRoutes(sources);
  if (shadowing.length > 0) {
    errors.push(`public/ holds a file with the path of a route, and Astro ships it instead of the route: ${shadowing.join(', ')}`);
  }

  if (errors.length > 0) {
    throw new Error(`check-build failed:\n- ${errors.join('\n- ')}`);
  }
  return { mode, pages: pages.length };
}

module.exports = {
  BASE_PHOTO_TRAINERS,
  FRAME,
  MIN_W_NODE_CSS_COVERAGE,
  VENDOR_LICENCES,
  WEBFLOW_PAGE_ID_PATTERN,
  analyzeTrainerPage,
  analyzeWebflowPage,
  checkBuild,
  checkFrame,
  detectMode,
  extractAttribute,
  extractIds,
  publicFilesShadowingRoutes,
};

if (require.main === module) {
  try {
    const profile = readProfile();
    const result = checkBuild();
    console.log(`check-build: ${result.pages} page(s) verified in ${result.mode} mode (profile ${profile})`);
    console.log('check-build: CDN webflow.js, hashed own assets, no-cache runtime configs and generated maps config verified');
    console.log('check-build: site stylesheet equals its legacy clean-css minification, no range media queries');
    console.log('check-build: licence texts of the vendored code served at /js/vendor/ with the source bytes');
    console.log('check-build: cookie settings, isolated analytics profile and technical beacon placement verified');
    console.log('check-build: Webflow page ids, duplicate ids and w-node CSS coverage verified');
    console.log('check-build: every trainer page has rules for its w-node ids and its photo class');
    console.log('check-build: trainer pages have the collection headings and unique titles and descriptions');
    console.log('check-build: branded native-select chevron, reduced-motion fallback and review scoping verified');
    console.log('check-build: no file in public/ takes the path of a page or an endpoint');
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
