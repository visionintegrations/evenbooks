import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { authMeta } from '@/data/engine/onboarding';
import { setAppName } from './app-name';

/**
 * Loads the program name from the public auth meta (the same answer the
 * sign-in pages use) and keeps the document title and the name hook in step.
 * A failed load leaves the default: nothing depends on it.
 */
export function AppNameSync() {
  const meta = useQuery({ queryKey: ['auth-meta'], queryFn: authMeta, staleTime: 60_000, retry: false });
  const name = meta.data?.appName;
  useEffect(() => {
    if (name) setAppName(name);
  }, [name]);
  return null;
}
