/**
 * Evenbooks: proxy trust and HTTP response headers for the API server.
 *
 * - `TRUST_PROXY`: how many reverse-proxy hops in front of the server to trust for the client
 *   address (`req.ip`), or an Express trust list (for example `loopback, uniquelocal`).
 *   Unset, empty, `0` or `false` trusts nothing (bare dev). The Docker stack sets `1` (Envoy).
 *   `true` (trust every hop) is refused because any client could then choose its own address.
 * - Headers: every response gets `nosniff`, a referrer policy, a frame-blocking policy and a
 *   permissions policy. API responses (JSON) also get a strict CSP. The HTML that the PDF
 *   renderer loads from `/public` gets a CSP that blocks scripts, frames and plugins while still
 *   allowing its styles, fonts and images. HSTS is sent only for requests that arrived over TLS.
 */
import type { NextFunction, Request, Response } from 'express';

export type TrustProxySetting = number | string | false;

export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  const value = String(raw ?? '').trim();
  if (!value || value === '0' || value.toLowerCase() === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  if (value.toLowerCase() === 'true') {
    throw new Error(
      'TRUST_PROXY=true would trust every proxy hop; set the number of proxies in front of the server (for example 1).',
    );
  }
  return value;
}

export const API_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export const PDF_SOURCE_CSP =
  "script-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";

export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

export const HSTS_VALUE = 'max-age=31536000; includeSubDomains';

export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

  const path = req.path || req.url || '';
  if (path === '/api' || path.startsWith('/api/')) {
    res.setHeader('Content-Security-Policy', API_CSP);
  } else if (path.startsWith('/public/')) {
    res.setHeader('Content-Security-Policy', PDF_SOURCE_CSP);
  }
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', HSTS_VALUE);
  }
  next();
}
