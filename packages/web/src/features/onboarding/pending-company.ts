import { PENDING_COMPANY_KEY } from '@/lib/auth/session';

/**
 * The business name typed on the sign-up page, carried to the company setup step. Sign-up creates only the account
 * (the engine has no company yet), so the name waits here, in this browser tab, until setup asks for it.
 */
const KEY = PENDING_COMPANY_KEY;

export function savePendingCompanyName(name: string) {
  const v = name.trim();
  try {
    if (v) sessionStorage.setItem(KEY, v);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the setup form is simply empty */
  }
}

export function readPendingCompanyName(): string {
  try {
    return sessionStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

export function clearPendingCompanyName() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
