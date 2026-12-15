// Apply the saved theme before first paint to avoid a light flash in dark mode.
// A same-origin file, not an inline script, so the proxy's CSP (script-src 'self') allows it.
// Loaded without defer/async from <head> in index.html; keep the key in step with src/lib/theme.ts.
try {
  var t = localStorage.getItem('evenbooks.theme');
  if (t === 'dark') {
    document.documentElement.classList.add('dark');
  }
} catch (e) {}
