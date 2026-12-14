(function () {
  if (window.parent === window || window.parent !== window.top || window.origin !== 'null') {
    return;
  }
  const config = JSON.parse(document.documentElement.dataset.cookieAnalyticsFrame);
  if (!['fixture', 'metrika'].includes(config.mode)) {
    return;
  }

  const protocol = 'zvenfit:analytics:';
  let attempt;
  let phase = 'waiting';
  let page;
  let expiresAt;

  function exactFields(value, keys) {
    return (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every(key => Object.hasOwn(value, key))
    );
  }

  function validOrigin(origin) {
    try {
      const url = new URL(origin);

      return (
        ['https:', 'http:'].includes(url.protocol) &&
        url.origin === origin &&
        origin !== config.origin &&
        origin.length <= 300
      );
    } catch {
      return false;
    }
  }

  function validPage(payload) {
    if (
      !exactFields(payload, ['path', 'referrerOrigin', 'utm']) ||
      !config.paths.includes(payload.path) ||
      payload.path.length > 250 ||
      (payload.referrerOrigin !== null && !validOrigin(payload.referrerOrigin)) ||
      !payload.utm ||
      typeof payload.utm !== 'object' ||
      Array.isArray(payload.utm)
    ) {
      return false;
    }

    return Object.entries(payload.utm).every(
      ([key, value]) => Object.hasOwn(config.allowlist, key) && config.allowlist[key].includes(value),
    );
  }

  function respond(type) {
    window.parent.postMessage({ type: protocol + type, attempt }, config.origin);
  }

  function ready() {
    phase = 'ready';
    respond('ready');
  }

  function complete(type) {
    if (phase === 'finished') {
      return;
    }
    phase = 'finished';
    respond(type);
  }

  function consentIsCurrent() {
    return Date.now() < expiresAt;
  }

  function loadSdk() {
    if (!consentIsCurrent()) {
      complete('error');

      return;
    }
    if (config.mode === 'fixture') {
      ready();

      return;
    }
    window.ym = function (...args) {
      (window.ym.a ||= []).push(args);
    };
    window.ym.l = Date.now();
    const tag = document.createElement('script');
    tag.src = 'https://mc.yandex.ru/metrika/tag.js';
    tag.referrerPolicy = 'no-referrer';
    tag.addEventListener('load', () => (consentIsCurrent() ? ready() : complete('error')), { once: true });
    tag.addEventListener('error', () => complete('error'), { once: true });
    document.head.append(tag);
  }

  function hit() {
    if (!consentIsCurrent()) {
      complete('error');

      return;
    }
    phase = 'sending';
    if (config.mode === 'fixture') {
      fetch(config.origin + '/js/cookie-analytics-frame.html', {
        method: 'POST',
        body: JSON.stringify(page),
        mode: 'no-cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      }).then(
        () => complete('sent'),
        () => complete('error'),
      );

      return;
    }
    const url = new URL(page.path, config.origin);
    for (const [key, value] of Object.entries(page.utm)) {
      url.searchParams.set(key, value);
    }
    try {
      const counter = Number(config.counterId);
      if (!consentIsCurrent()) {
        complete('error');

        return;
      }
      window.ym(counter, 'init', { defer: true });
      if (!consentIsCurrent()) {
        complete('error');

        return;
      }
      window.ym(counter, 'hit', url.href, {
        referer: page.referrerOrigin ?? '',
        callback: () => complete('sent'),
      });
    } catch {
      complete('error');
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== config.origin) {
      return;
    }
    const data = event.data;
    if (
      phase === 'waiting' &&
      exactFields(data, ['type', 'attempt', 'page', 'expiresAt']) &&
      data.type === protocol + 'start' &&
      Number.isSafeInteger(data.attempt) &&
      data.attempt > config.attemptBase &&
      data.attempt < config.attemptBase + 512 &&
      Number.isSafeInteger(data.expiresAt) &&
      data.expiresAt > Date.now() &&
      validPage(data.page) &&
      new TextEncoder().encode(JSON.stringify(data)).length <= 1024
    ) {
      phase = 'loading';
      attempt = data.attempt;
      page = data.page;
      expiresAt = data.expiresAt;
      loadSdk();
    } else if (
      phase === 'ready' &&
      exactFields(data, ['type', 'attempt']) &&
      data.type === protocol + 'hit' &&
      data.attempt === attempt
    ) {
      hit();
    }
  });
})();
