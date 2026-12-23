import { useSession } from '@/lib/auth/session';

/** True when the screens show sample fixtures (demo session), so they can show the "Sample data" marker. */
export function useIsSampleData(): boolean {
  return useSession()?.mode === 'demo';
}
