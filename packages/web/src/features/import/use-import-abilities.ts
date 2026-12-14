import { useCan } from '@/lib/permissions';
import { importAbilities } from './import-logic';
import type { ImportAbilities } from './types';

/** Import steps the signed-in user's role allows (all false while the role loads). */
export function useImportAbilities(): ImportAbilities {
  return importAbilities(useCan());
}
