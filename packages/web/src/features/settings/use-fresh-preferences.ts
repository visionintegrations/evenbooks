import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { q } from '@/data/queries';
import type { Preferences } from '@/data/types';

/**
 * Settings for a new sales form (G39). The next number moves on each save, so a cached copy may be out of date:
 * this waits for one fresh read before the form takes its defaults. A failed read still settles, with no
 * preferences: the form then opens blank and the engine numbers the document on save. Disabled (`enabled` false)
 * means settled at once.
 */
export function useFreshPreferences(enabled = true): { ready: boolean; prefs: Preferences | undefined } {
  const query = useQuery({ ...q.preferences(), refetchOnMount: 'always', enabled });
  const [settled, setSettled] = useState(false);
  if (!settled && enabled && !query.isFetching && (query.data !== undefined || query.isError))
    setSettled(true);
  return { ready: !enabled || settled, prefs: query.data };
}
