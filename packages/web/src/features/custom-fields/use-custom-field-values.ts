import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '@/lib/api/errors';
import { blankRecordFields, changedValues, valueProblem } from './logic';
import { cfq, cfs } from './queries';
import type { CustomFieldEntityType, RecordField } from './types';

export interface CustomFieldValuesState {
  fields: RecordField[];
  edits: Record<number, string>;
  problems: Record<number, string>;
  setValue: (fieldId: number, value: string) => void;
  /** Saves changed values after the record is saved; returns an error message, or null when all is well. */
  save: (entityId: string) => Promise<string | null>;
  /** The last save failed: the form keeps the values and the block offers a retry. */
  failed: { entityId: string; message: string } | null;
  retry: () => Promise<string | null>;
}

/**
 * Custom field values for one record. The engine saves the record first (it returns the id); then `save(id)`
 * writes the values in a second call. A failure keeps the typed values so the user can retry.
 */
export function useCustomFieldValues(type: CustomFieldEntityType, entityId?: string): CustomFieldValuesState {
  const queryClient = useQueryClient();
  const defs = useQuery({ ...cfq.list(), enabled: !entityId });
  const loaded = useQuery({ ...cfq.values(type, entityId ?? ''), enabled: Boolean(entityId) });
  const fields = entityId ? (loaded.data ?? []) : blankRecordFields(defs.data ?? [], type);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [failed, setFailed] = useState<CustomFieldValuesState['failed']>(null);

  const problems: Record<number, string> = {};
  for (const f of fields) {
    const edit = edits[f.fieldId];
    const p = edit !== undefined ? valueProblem(f, edit) : null;
    if (p) problems[f.fieldId] = p;
  }

  const save = async (id: string): Promise<string | null> => {
    const firstProblem = Object.values(problems)[0];
    if (firstProblem) {
      const message = `Custom fields were not saved: ${firstProblem}`;
      setFailed({ entityId: id, message });
      return message;
    }
    const changes = changedValues(fields, edits);
    if (!changes.length) {
      setFailed(null);
      return null;
    }
    try {
      const next = await cfs().putValues(type, id, changes);
      queryClient.setQueryData(cfq.values(type, id).queryKey, next);
      setEdits({});
      setFailed(null);
      return null;
    } catch (err) {
      const message = `Custom fields were not saved: ${errorMessage(err)}`;
      setFailed({ entityId: id, message });
      return message;
    }
  };

  return {
    fields,
    edits,
    problems,
    setValue: (fieldId, value) => setEdits((e) => ({ ...e, [fieldId]: value })),
    save,
    failed,
    retry: () => (failed ? save(failed.entityId) : Promise.resolve(null)),
  };
}
