/**
 * Shared bits of the public (no sign-in, no app shell) pages: the `noindex` robots meta while mounted, the page
 * frame with the organization header, and the friendly "link no longer works" page.
 */
import { useEffect, type ReactNode } from 'react';
import { ApiError } from '@/lib/api/errors';
import { publicErrorText } from './public-errors';

/** Adds `<meta name="robots" content="noindex">` (and no-referrer) while the page is mounted. */
export function useNoIndex() {
  useEffect(() => {
    const added: HTMLMetaElement[] = [];
    const add = (name: string, content: string) => {
      const meta = document.createElement('meta');
      meta.name = name;
      meta.content = content;
      document.head.appendChild(meta);
      added.push(meta);
    };
    add('robots', 'noindex');
    add('referrer', 'no-referrer');
    return () => added.forEach((m) => m.remove());
  }, []);
}

export function PublicFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  useNoIndex();
  return (
    <main className="min-h-screen bg-bg px-4 py-10 text-fg">
      <div
        className={`mx-auto ${wide ? 'max-w-4xl' : 'max-w-3xl'} rounded-lg border border-border bg-surface p-6 shadow-sm`}
      >
        {children}
      </div>
    </main>
  );
}

export function OrgHeader({
  name,
  address,
  logoUri,
}: {
  name: string;
  address: string;
  logoUri?: string | null;
}) {
  return (
    <header className="flex items-center gap-3 border-b border-border pb-4">
      {logoUri ? <img src={logoUri} alt="" className="h-10 w-auto max-w-[120px] object-contain" /> : null}
      <div>
        <p className="text-lg font-semibold">{name}</p>
        {address ? <p className="whitespace-pre-line text-sm text-muted">{address}</p> : null}
      </div>
    </header>
  );
}

/** True for a bad, turned-off or expired link. */
export const isDeadLink = (err: unknown) =>
  err instanceof ApiError && (err.status === 404 || err.status === 410);

/** The friendly page for a dead link; other errors get the plain explanation. */
export function LinkProblem({ error, what }: { error: unknown; what: string }) {
  return (
    <div role="alert">
      {isDeadLink(error) ? (
        <>
          <h1 className="text-xl font-semibold">This link no longer works</h1>
          <p className="mt-2 text-sm text-muted">
            It may have expired or been turned off. Contact the business that sent it to you for a new one.
          </p>
        </>
      ) : (
        <>
          <h1 className="text-xl font-semibold">{what} unavailable</h1>
          <p className="mt-2 text-sm text-muted">{publicErrorText(error)}</p>
        </>
      )}
    </div>
  );
}
