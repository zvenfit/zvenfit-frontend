/* eslint max-lines: ["error", 420] -- The deferred classic script shares a lock and lifecycle for the active iframe. */
(function () {
  const region = document.querySelector('[data-cookie-consent]');
  const config = JSON.parse(region.dataset.cookieConsent);
  const key = 'zvenfit_cookie_consent';
  const pendingDeny = 'pending-deny';
  const close = region.querySelector('[data-cookie-close]');
  const status = region.querySelector('[data-cookie-status]');
  const available = config.mode !== 'disabled' && window.location.origin === config.origin;
  const protocol = 'zvenfit:analytics:';
  let channel;
  let opener;
  let allowedRecord = null;
  let generation = 0;
  let current = null;
  let reserved = false;
  let started = false;
  let suspended = false;
  let blockedInTab = null;
  let decisionChange = 0;
  function bestEffort(action) {
    try {
      action();
    } catch {
      // Browser privacy settings may prevent removing or blocking old data.
    }
  }
  function cleanLegacyData() {
    bestEffort(() => window.localStorage.removeItem('zvenfit_attribution'));
    bestEffort(() => window.sessionStorage.removeItem('zvenfit_attribution'));
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    const host = window.location.hostname;
    const domains = ['', `; Domain=${host}`].concat(host.endsWith('.zvenfit.ru') ? ['; Domain=zvenfit.ru'] : []);
    bestEffort(() => {
      for (const name of config.cookies) {
        for (const domain of domains) {
          document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax${secure}${domain}`;
        }
      }
    });
  }
  function parseDecision(raw) {
    try {
      const row = JSON.parse(raw);
      const now = Date.now();
      const valid =
        row &&
        Object.keys(row).length === 4 &&
        row.version === config.version &&
        ['allow', 'deny'].includes(row.choice) &&
        [row.decidedAt, row.expiresAt].every(Number.isSafeInteger) &&
        row.decidedAt > 0 &&
        row.decidedAt <= now &&
        row.expiresAt > now &&
        row.expiresAt - row.decidedAt === config.durationMs;

      return valid ? row : null;
    } catch {
      return null;
    }
  }
  function writeAndVerify(raw) {
    window.localStorage.setItem(key, raw);
    if (window.localStorage.getItem(key) !== raw) {
      throw new Error('cookie decision write failed');
    }
  }
  function withDecisionLock(action, failed = showFailure) {
    // Serialize decision writes, storage probes, and in-flight frame commands.
    try {
      window.navigator.locks.request(key, action).catch(failed);
    } catch {
      failed();
    }
  }
  function blockTab(reason = 'deny') {
    let marker = blockedInTab === pendingDeny ? pendingDeny : reason;
    bestEffort(() => {
      if (window.sessionStorage.getItem(key) === pendingDeny) {
        marker = pendingDeny;
      }
    });
    blockedInTab = marker;
    bestEffort(() => window.sessionStorage.setItem(key, marker));
  }
  function showFailure() {
    revoke();
    status.textContent = 'Не удалось сохранить настройки cookie. Аналитика в этой вкладке отключена.';
    region.hidden = false;
  }
  function closeSettings() {
    region.hidden = true;
    close.hidden = true;
    opener?.focus();
    opener = null;
  }
  function stop() {
    const previous = current;
    current = null;
    clearTimeout(previous?.timeout);
    previous?.iframe.remove();
    previous?.release?.();
  }
  function revoke() {
    allowedRecord = null;
    stop();
  }
  function pageVisible() {
    return !suspended && document.visibilityState === 'visible';
  }
  function permitted(initial = false) {
    try {
      const marker = window.sessionStorage.getItem(key);
      if (blockedInTab || marker === 'deny' || marker === pendingDeny) {
        throw new Error('decision was blocked in this tab');
      }
      const raw = window.localStorage.getItem(key);
      const row = parseDecision(raw);
      if (row?.choice === 'allow' && (initial || raw === allowedRecord)) {
        writeAndVerify(raw);
        allowedRecord = raw;

        return pageVisible();
      }
      revoke();
      region.hidden = Boolean(row) && region.hidden;
    } catch {
      showFailure();
    }

    return false;
  }
  function pagePayload() {
    const utm = {};
    const params = new URLSearchParams(window.location.search);
    for (const [name, values] of Object.entries(config.allowlist)) {
      const incoming = params.getAll(name);
      if (incoming.length === 1 && values.includes(incoming[0])) {
        utm[name] = incoming[0];
      }
    }
    let referrerOrigin = null;
    try {
      const referrer = new URL(document.referrer);
      const http = ['https:', 'http:'].includes(referrer.protocol);
      if (http && referrer.origin !== config.origin && referrer.origin.length <= 300) {
        referrerOrigin = referrer.origin;
      }
    } catch {
      /* A direct visit has no referrer. */
    }

    return { path: config.path, referrerOrigin, utm };
  }
  function send(active, type, fields = {}) {
    const message = { type: protocol + type, attempt: active.attempt, ...fields };
    if (new TextEncoder().encode(JSON.stringify(message)).length > 1024) {
      stop();

      return;
    }

    // The lock is released by the reply or after stop() removes the frame.
    return new Promise(resolve => {
      active.release = resolve;
      active.iframe.contentWindow.postMessage(message, '*');
    });
  }
  function start() {
    if (started || reserved || !pageVisible() || generation === 511) {
      return;
    }
    started = true;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.title = 'Изолированная статистика посещений';
    iframe.tabIndex = -1;
    iframe.hidden = true;
    iframe.src = '/js/cookie-analytics-frame.html';
    const active = {
      iframe,
      attempt: config.attemptBase + ++generation,
      timeout: setTimeout(stop, 5000),
      phase: 'loading',
    };
    current = active;
    iframe.addEventListener(
      'load',
      () =>
        withDecisionLock(() => {
          if (current === active && permitted()) {
            active.phase = 'waiting';

            return send(active, 'start', { page: pagePayload() });
          }
        }),
      { once: true },
    );
    document.body.append(iframe);
  }

  window.addEventListener('message', event => {
    const active = current;
    const message = event.data;
    if (
      !active ||
      event.origin !== 'null' ||
      event.source !== active.iframe.contentWindow ||
      !message ||
      typeof message !== 'object' ||
      Object.keys(message).length !== 2 ||
      message.attempt !== active.attempt
    ) {
      return;
    }
    if (message.type === protocol + 'ready' && active.phase === 'waiting') {
      active.phase = 'ready';
      active.release();
      active.release = undefined;
      withDecisionLock(() => {
        if (current !== active) {
          return;
        }
        if (!permitted()) {
          stop();

          return;
        }
        active.phase = 'sending';
        reserved = true;

        return send(active, 'hit');
      });
    } else if (
      message.type === protocol + 'error' ||
      (message.type === protocol + 'sent' && active.phase === 'sending')
    ) {
      stop();
    }
  });
  function failedChoice(notify) {
    blockTab();
    showFailure();
    if (notify) {
      channel?.postMessage('failed-deny');
    }
  }
  function invalidateAfterFailedDeny(raw) {
    // A later choice can only write after cleanup releases the lock.
    try {
      window.localStorage.removeItem(key);
    } catch {
      bestEffort(() => window.localStorage.setItem(key, raw));
    }
  }
  function persistChoice(choice) {
    const decidedAt = Date.now();
    const record = { version: config.version, choice, decidedAt, expiresAt: decidedAt + config.durationMs };
    const raw = JSON.stringify(record);
    // A failed read-back or final write can only leave a non-authorizing candidate.
    const candidate = choice === 'allow' ? JSON.stringify({ ...record, choice: 'pending' }) : raw;
    let cleanup = choice === 'deny';
    let restorePending = false;
    try {
      window.localStorage.setItem(key, candidate);
      if (window.localStorage.getItem(key) !== candidate) {
        cleanup = false;
        throw new Error('cookie decision write failed');
      }
      restorePending = choice === 'allow' && window.sessionStorage.getItem(key) === pendingDeny;
      window.sessionStorage.removeItem(key);
      if (choice === 'allow') {
        window.localStorage.setItem(key, raw);
      }
    } catch {
      if (cleanup) {
        invalidateAfterFailedDeny(raw);
      }
      if (restorePending) {
        blockTab(pendingDeny);
      }
      failedChoice(choice === 'deny');

      return;
    }
    blockedInTab = null;
    status.textContent = '';
    closeSettings();
    if (choice === 'allow') {
      started = allowedRecord !== null && started;
      allowedRecord = raw;
      start();
    }
  }
  function save(choice) {
    const change = ++decisionChange;
    if (choice === 'deny') {
      revoke();
      blockTab(pendingDeny);
      channel?.postMessage('deny');
      cleanLegacyData();
    }
    const persistLatest = () => {
      if (change === decisionChange) {
        persistChoice(choice);
      }
    };
    withDecisionLock(persistLatest, () => failedChoice(choice === 'deny'));
  }
  function restoreDecision(initial = false) {
    if (window.sessionStorage.getItem(key) === pendingDeny) {
      blockedInTab = pendingDeny;
      revoke();
      persistChoice('deny');
    } else if (permitted(initial) && initial) {
      start();
    }
  }

  document.addEventListener('click', event => {
    const link = event.target.closest?.('[data-cookie-settings]');
    if (link && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      opener = link;
      close.hidden = false;
      region.hidden = false;
      region.focus();
    }
  });
  document.addEventListener('focusout', event => {
    if (event.target.matches('input, select, textarea') && region.contains(event.relatedTarget)) {
      region.dataset.cookieFlow = '';
    } else if (region.contains(event.target) && !region.contains(event.relatedTarget)) {
      delete region.dataset.cookieFlow;
    }
  });
  close.addEventListener('click', closeSettings);
  if (typeof window.ResizeObserver === 'function') {
    const observer = new window.ResizeObserver(() => {
      const fixed = !region.hidden && window.getComputedStyle(region).position === 'fixed';
      const top = region.getBoundingClientRect().top;
      const offset = fixed ? Math.ceil(window.innerHeight - top) : 0;
      document.documentElement.style.setProperty('--cookie-consent-offset', `${offset}px`);
    });
    observer.observe(region);
  }
  cleanLegacyData();
  if (!available) {
    region.dataset.cookieDisabled = '';
    status.textContent = 'Аналитика на сайте отключена.';

    return;
  }
  region.querySelector('[data-cookie-allow]').addEventListener('click', () => save('allow'));
  region.querySelector('[data-cookie-deny]').addEventListener('click', () => save('deny'));
  function onWithdrawal(event) {
    if (event.data !== 'deny' && event.data !== 'failed-deny') {
      return;
    }
    revoke();
    if (event.data === 'failed-deny') {
      blockTab();
    }
    cleanLegacyData();
    withDecisionLock(() => permitted());
  }
  function listenForWithdrawals() {
    if (!channel && typeof window.BroadcastChannel === 'function') {
      channel = new window.BroadcastChannel(key);
      channel.addEventListener('message', onWithdrawal);
    }
  }
  listenForWithdrawals();
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      if (parseDecision(event.newValue)?.choice !== 'allow') {
        revoke();
        cleanLegacyData();
      }
      withDecisionLock(() => permitted());
    }
  });
  window.addEventListener('pagehide', () => {
    suspended = true;
    stop();
    channel?.close();
    channel = null;
  });
  window.addEventListener('pageshow', event => {
    suspended = false;
    listenForWithdrawals();
    withDecisionLock(() => (event.persisted ? restoreDecision() : permitted()));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      stop();

      return;
    }
    withDecisionLock(() => {
      if (permitted()) {
        start();
      }
    });
  });
  withDecisionLock(() => {
    if (decisionChange === 0) {
      restoreDecision(true);
    }
  });
})();
