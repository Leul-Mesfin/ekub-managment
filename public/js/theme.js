/**
 * Light / dark theme (change request 2026-12). Loaded as a classic script in <head> so the
 * theme is applied before the page paints. The choice is remembered per browser; without a
 * choice the operating system setting is followed.
 */
(function () {
  var KEY = 'ekub.theme';
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function stored() {
    try { var v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; } catch (e) { return null; }
  }
  function current() { return stored() || (media && media.matches ? 'dark' : 'light'); }
  function apply() { document.documentElement.setAttribute('data-theme', current()); }

  window.ekubTheme = {
    current: current,
    set: function (theme) {
      try { localStorage.setItem(KEY, theme); } catch (e) { /* private mode: applies to this page only */ }
      document.documentElement.setAttribute('data-theme', theme);
      window.dispatchEvent(new CustomEvent('ekub-theme', { detail: theme }));
    },
    toggle: function () { this.set(current() === 'dark' ? 'light' : 'dark'); },
  };

  apply();
  if (media && media.addEventListener) media.addEventListener('change', function () { if (!stored()) apply(); });
})();
