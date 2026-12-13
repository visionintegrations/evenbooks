import { vi } from 'vitest';

export type Route = (req: Request, body: unknown) => { status?: number; body: unknown } | undefined;

/** Stub fetch with a router; records every request. */
export function stubEngine(route: Route) {
  const calls: { method: string; path: string; search: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url);
      const text = req.method === 'GET' ? '' : await req.text();
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ method: req.method, path: url.pathname, search: url.search, body });
      const r = route(req, body) ?? {
        status: 404,
        body: { message: `Cannot ${req.method} ${url.pathname}` },
      };
      return new Response(JSON.stringify(r.body), {
        status: r.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return calls;
}
