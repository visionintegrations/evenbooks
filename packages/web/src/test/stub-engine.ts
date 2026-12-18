import { vi } from 'vitest';

type Reply = { status?: number; body: unknown } | undefined;
/** A route answers at once, or later (a promise) to test what a screen shows while a request is in flight. */
export type Route = (req: Request, body: unknown) => Reply | Promise<Reply>;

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
      const r = (await route(req, body)) ?? {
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
