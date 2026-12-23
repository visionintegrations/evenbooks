import type { ReactNode } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { isAddScreen, useWriteLock } from './write-lock';

/** A view-only role that opens an add screen by its address gets a plain notice, not a form it can't save. */
export function AddScreenGate({ children }: { children: ReactNode }) {
  const locked = useWriteLock();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  if (!locked || !isAddScreen(pathname)) return children;
  return (
    <div className="mx-auto max-w-[640px] px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">You can view but not add</h1>
      <p className="mt-2 text-sm text-muted">
        Your role in this company lets you look at records, not create them.
      </p>
      <Link to="/dashboard" className="mt-4 inline-block text-sm font-medium text-primary hover:underline">
        Go to the dashboard
      </Link>
    </div>
  );
}
