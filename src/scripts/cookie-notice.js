(() => {
  const notice = document.querySelector('[data-cookie-consent]');
  const key = 'zvenfit_cookie_notice_v1';

  const resize =
    window.ResizeObserver &&
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--cookie-notice-height', notice.offsetHeight + 'px');
    });

  const form = document.querySelector('#tg-send');
  const formPauseMs = 10_000;
  let resumeTimer;

  // CSS keeps the notice hidden during focus and submission, however long they last.
  // Restart the grace period on blur and on taps that do not focus a field.
  function pauseForForm() {
    if (notice.hidden) {
      return;
    }
    clearTimeout(resumeTimer);
    notice.classList.add('is-form-paused');
    resumeTimer = setTimeout(() => notice.classList.remove('is-form-paused'), formPauseMs);
  }

  form?.addEventListener('focusout', pauseForForm);
  form?.addEventListener('pointerdown', pauseForForm);

  // Tapping outside the form removes focus, but the submission error is still visible.
  // Webflow changes the error's role from alert to region after initialization.
  const formError = form?.querySelector('.w-form-fail');
  const errorVisibility =
    formError &&
    window.IntersectionObserver &&
    new IntersectionObserver(([entry]) => {
      notice.classList.toggle('has-visible-form-error', entry.isIntersecting);
    });

  function hide() {
    notice.hidden = true;
    clearTimeout(resumeTimer);
    resize?.disconnect();
    errorVisibility?.disconnect();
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

  notice.querySelector('[data-cookie-dismiss="page"]').addEventListener('click', hide);
  notice.querySelector('[data-cookie-dismiss="remember"]').addEventListener('click', () => {
    hide();
    try {
      localStorage.setItem(key, '1');
    } catch {
      // The notice stays closed on this page even if saving fails.
    }
  });

  notice.hidden = false;
  resize?.observe(notice);
  errorVisibility?.observe(formError);
  hideIfDismissed();
  window.addEventListener('pageshow', hideIfDismissed);
  window.addEventListener('storage', event => {
    if (event.key === key) {
      hideIfDismissed();
    }
  });
})();
