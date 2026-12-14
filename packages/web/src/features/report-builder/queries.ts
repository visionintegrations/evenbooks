/** Data seam of the report builder: the engine for signed-in sessions, the in-memory sample otherwise. */
import { queryOptions } from '@tanstack/react-query';
import { getSession } from '@/lib/auth/session';
import { reportBuilderEngine } from './engine';
import { reportBuilderSample } from './mocks';
import type { ReportBuilderSource, ReportSpec, Source } from './types';

export const rbs = (): ReportBuilderSource =>
  getSession()?.mode === 'api' ? reportBuilderEngine : reportBuilderSample;

export const RB_KEY = ['report-builder'] as const;

export const rbq = {
  fields: (source: Source) =>
    queryOptions({
      queryKey: [...RB_KEY, 'fields', source],
      queryFn: () => rbs().fields(source),
      staleTime: 60_000,
    }),
  run: (spec: ReportSpec) =>
    queryOptions({ queryKey: [...RB_KEY, 'run', spec], queryFn: () => rbs().run(spec), retry: false }),
  groups: () => queryOptions({ queryKey: ['reports', 'groups'], queryFn: () => rbs().groups() }),
  saved: (id: number) =>
    queryOptions({ queryKey: [...RB_KEY, 'saved', id], queryFn: () => rbs().getSaved(id) }),
};
