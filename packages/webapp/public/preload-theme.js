const preference = localStorage.getItem('theme');
// Evenbooks: relative to the base path, so it also matches /classic/payment/...
const basePath = (import.meta.env?.BASE_URL ?? '/').replace(/\/$/, '');
const paymentPortal = window.location.pathname
  .slice(basePath.length)
  .startsWith('/payment');
const preferDark =
  preference === 'dark' ||
  (!preference && window.matchMedia('(prefers-color-scheme: dark)').matches);

if (paymentPortal || preference === 'light' || preferDark) {
  const dark = !paymentPortal && preferDark;
  document.documentElement.classList.toggle('bp6-dark', dark);
  document.body.classList.toggle('bp6-dark', dark);
}
