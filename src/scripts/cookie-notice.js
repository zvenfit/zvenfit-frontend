(() => {
  const notice = document.querySelector('[data-cookie-consent]');
  const key = 'zvenfit_cookie_notice_v1';

  const resize =
    window.ResizeObserver &&
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--cookie-notice-height', notice.offsetHeight + 'px');
    });

  function hide() {
    notice.hidden = true;
    resize?.disconnect();
  }

  function hideIfDismissed() {
    try {
      if (localStorage.getItem(key) === '1') {
        hide();
      }
    } catch {
      // Storage can be unavailable in private browsing.
    }
  }

  notice.querySelector('[data-cookie-dismiss]').addEventListener('click', () => {
    hide();
    try {
      localStorage.setItem(key, '1');
    } catch {
      // The notice stays closed on this page even if saving fails.
    }
  });

  notice.hidden = false;
  resize?.observe(notice);
  hideIfDismissed();
  window.addEventListener('pageshow', hideIfDismissed);
  window.addEventListener('storage', event => {
    if (event.key === key) {
      hideIfDismissed();
    }
  });
})();
