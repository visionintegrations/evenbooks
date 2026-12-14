/** Data seam of report schedules: the engine for signed-in sessions, the in-memory sample otherwise. */
import { queryOptions } from '@tanstack/react-query';
import { getSession } from '@/lib/auth/session';
import { reportSchedulesEngine } from './engine';
import { reportSchedulesSample } from './mocks';
import type { ReportSchedulesSource } from './types';

export const rss = (): ReportSchedulesSource =>
  getSession()?.mode === 'api' ? reportSchedulesEngine : reportSchedulesSample;

export const RS_KEY = ['report-schedules'] as const;

export const rsq = {
  list: (includeEnded: boolean) =>
    queryOptions({ queryKey: [...RS_KEY, 'list', includeEnded], queryFn: () => rss().list(includeEnded) }),
  one: (id: number) => queryOptions({ queryKey: [...RS_KEY, 'one', id], queryFn: () => rss().get(id) }),
  runs: (id: number) => queryOptions({ queryKey: [...RS_KEY, 'runs', id], queryFn: () => rss().runs(id) }),
  settings: () => queryOptions({ queryKey: [...RS_KEY, 'settings'], queryFn: () => rss().settings() }),
  // The users list may be refused (seat feature, role); the form then takes typed addresses only.
  users: () =>
    queryOptions({
      queryKey: [...RS_KEY, 'users'],
      queryFn: () => rss().users(),
      retry: false,
      staleTime: 5 * 60_000,
    }),
};
