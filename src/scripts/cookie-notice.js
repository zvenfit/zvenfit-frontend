(() => {
  const notice = document.querySelector('[data-cookie-consent]');
  const key = 'zvenfit_cookie_notice_v1';

  function hideIfDismissed() {
    try {
      if (localStorage.getItem(key) === '1') {
        notice.hidden = true;
      }
    } catch {
      // Storage can be unavailable in private browsing.
    }
  }

  notice.querySelector('[data-cookie-dismiss]').addEventListener('click', () => {
    notice.hidden = true;
    try {
      localStorage.setItem(key, '1');
    } catch {
      // The notice stays closed on this page even if saving fails.
    }
  });

  notice.hidden = false;
  hideIfDismissed();
  window.addEventListener('pageshow', hideIfDismissed);
  window.addEventListener('storage', event => {
    if (event.key === key) {
      hideIfDismissed();
    }
  });
})();
