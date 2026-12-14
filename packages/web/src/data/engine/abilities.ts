/** The signed-in user's role abilities, from the engine's boot endpoint. Cached per session (`resetAbilities`). */
import type { Ability } from '@/lib/permissions';
import { request } from './http';

let abilitiesPromise: Promise<Ability[] | null> | null = null;

/** null (= UNREADABLE, allow everything; the engine still checks) when the role can't be read; retried next call. */
export function abilities(): Promise<Ability[] | null> {
  abilitiesPromise ??= request<{ abilities?: Ability[] }>('GET', '/api/dashboard/boot')
    .then((r) => {
      if (Array.isArray(r?.abilities)) return r.abilities;
      abilitiesPromise = null;
      return null;
    })
    .catch(() => {
      abilitiesPromise = null;
      return null;
    });
  return abilitiesPromise;
}

export function resetAbilities(): void {
  abilitiesPromise = null;
}
