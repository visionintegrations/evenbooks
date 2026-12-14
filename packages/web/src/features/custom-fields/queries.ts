/** Data seam of custom fields: the engine for signed-in sessions, the in-memory sample otherwise. */
import { queryOptions } from '@tanstack/react-query';
import { getSession } from '@/lib/auth/session';
import { customFieldsEngine } from './engine';
import { customFieldsSample } from './mocks';
import type { CustomFieldEntityType, CustomFieldsSource } from './types';

export const cfs = (): CustomFieldsSource =>
  getSession()?.mode === 'api' ? customFieldsEngine : customFieldsSample;

export const CF_KEY = ['custom-fields'] as const;

export const cfq = {
  list: () => queryOptions({ queryKey: [...CF_KEY, 'list'], queryFn: () => cfs().list() }),
  values: (type: CustomFieldEntityType, id: string) =>
    queryOptions({ queryKey: [...CF_KEY, 'values', type, id], queryFn: () => cfs().getValues(type, id) }),
};
