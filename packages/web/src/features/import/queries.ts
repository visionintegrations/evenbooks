/**
 * Import mutations: the engine for signed-in sessions, the canned sample plans for demo sessions (which never
 * call the engine).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { q } from '@/data/queries';
import { qboImportApi } from '@/data/engine/qboImport';
import { useIsSampleData } from '@/data/use-sample-data';
import { invalidatedKeys } from './import-logic';
import { mockImport } from './mocks';
import type { ImportInput, QboResource } from './types';

export const importKeys = {
  all: ['import'] as const,
  dryRun: (resource: QboResource) => ['import', resource, 'dry-run'] as const,
  commit: (resource: QboResource) => ['import', resource, 'commit'] as const,
};

export function useDryRun(resource: QboResource) {
  const sample = useIsSampleData();
  return useMutation({
    mutationKey: importKeys.dryRun(resource),
    mutationFn: (input: ImportInput) =>
      sample ? mockImport.dryRun(resource, input) : qboImportApi.dryRun(resource, input),
  });
}

export function useCommit(resource: QboResource) {
  const sample = useIsSampleData();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: importKeys.commit(resource),
    mutationFn: (input: ImportInput) =>
      sample ? mockImport.commit(resource, input) : qboImportApi.commit(resource, input),
    onSettled: () => {
      // Also after a failure: some rows may have been saved before it.
      if (sample) return;
      for (const queryKey of invalidatedKeys(resource)) void qc.invalidateQueries({ queryKey });
    },
  });
}

/** The company's conversion (opening-balance) date, to prefill the upload step; null in sample sessions. */
export function useConversionDate(): string | null {
  const sample = useIsSampleData();
  const context = useQuery({ ...q.tieOutContext(), enabled: !sample });
  return sample ? null : (context.data?.conversionDate ?? null);
}
