import { useEffect, useState } from 'react';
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
  /** The first problem with the typed values, or null. Forms call this before saving the record itself. */
  check: () => string | null;
}

type Pending = { edits: Record<number, string>; failed: CustomFieldValuesState['failed'] };

/**
 * Values whose save failed for a record the hook did not know yet (a new record). The form then opens the
 * saved record (a new mount, keyed by its id), which picks them up here, so the typed values and the retry
 * banner survive the move from "new" to the saved record.
 */
const pending = new Map<string, Pending>();
const pendingKey = (type: CustomFieldEntityType, id: string) => `${type}:${id}`;

/**
 * Custom field values for one record. The engine saves the record first (it returns the id); then `save(id)`
 * writes the values in a second call. A failure keeps the typed values so the user can retry.
 */
export function useCustomFieldValues(type: CustomFieldEntityType, entityId?: string): CustomFieldValuesState {
  const queryClient = useQueryClient();
  const defs = useQuery({ ...cfq.list(), enabled: !entityId });
  const loaded = useQuery({ ...cfq.values(type, entityId ?? ''), enabled: Boolean(entityId) });
  const fields = entityId ? (loaded.data ?? []) : blankRecordFields(defs.data ?? [], type);
  const carried = entityId ? pending.get(pendingKey(type, entityId)) : undefined;
  const [edits, setEdits] = useState<Record<number, string>>(() => carried?.edits ?? {});
  const [failed, setFailed] = useState<CustomFieldValuesState['failed']>(() => carried?.failed ?? null);
  useEffect(() => {
    if (entityId) pending.delete(pendingKey(type, entityId));
  }, [type, entityId]);

  const problems: Record<number, string> = {};
  for (const f of fields) {
    const edit = edits[f.fieldId];
    const p = edit !== undefined ? valueProblem(f, edit) : null;
    if (p) problems[f.fieldId] = p;
  }

  const fail = (id: string, message: string) => {
    const next = { entityId: id, message };
    setFailed(next);
    if (id !== entityId) pending.set(pendingKey(type, id), { edits, failed: next });
    return message;
  };

  const save = async (id: string): Promise<string | null> => {
    const firstProblem = Object.values(problems)[0];
    if (firstProblem) return fail(id, `Custom fields were not saved: ${firstProblem}`);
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
      pending.delete(pendingKey(type, id));
      return null;
    } catch (err) {
      return fail(id, `Custom fields were not saved: ${errorMessage(err)}`);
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
    check: () => {
      const first = Object.entries(problems)[0];
      if (!first) return null;
      const name = fields.find((f) => f.fieldId === Number(first[0]))?.name ?? 'A custom field';
      return `${name}: ${first[1]}`;
    },
  };
}
