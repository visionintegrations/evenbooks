/**
 * Change password (design/m8-p5-users-profile.md Decision 4). The engine ends every other session and returns a new
 * token for this tab, which is swapped into the session so the page keeps working. When two-step is on there is
 * no new token (`signInRequired`), and the person signs in again; the same happens if the swap fails.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { membersDs } from '@/data/members/source';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { getSession, PASSWORD_CHANGED_KEY, sameUser, setSession, signOut } from '@/lib/auth/session';
import { setSigninNotice } from '@/lib/auth/two-step';
import { FieldError } from '@/features/users/parts';
import {
  PASSWORD_CHANGED_SIGN_IN,
  PASSWORD_MIN,
  validatePasswordForm,
  type PasswordErrors,
  type PasswordForm,
} from './profile-logic';

const EMPTY: PasswordForm = { currentPassword: '', newPassword: '', confirmPassword: '' };

/**
 * Swapping the token is a session change, which clears the query cache and remounts this page, so the
 * "Password changed" confirmation is kept in sessionStorage for this signed-in person (cleared on sign-out)
 * rather than in component state.
 */
function markChanged(on: boolean) {
  try {
    const email = getSession()?.email;
    if (on && email) sessionStorage.setItem(PASSWORD_CHANGED_KEY, JSON.stringify({ at: Date.now(), email }));
    else sessionStorage.removeItem(PASSWORD_CHANGED_KEY);
  } catch {
    /* ignore */
  }
}

/** How long the "Password changed" confirmation stays on the page. */
const CHANGED_NOTE_MS = 60_000;

/** Milliseconds the confirmation still has to show; 0 when there is none for this person. */
function changedNoteLeft(): number {
  try {
    const raw = sessionStorage.getItem(PASSWORD_CHANGED_KEY);
    const mark = raw ? (JSON.parse(raw) as { at?: unknown; email?: unknown }) : null;
    if (typeof mark?.at !== 'number' || mark.email !== getSession()?.email) return 0;
    return Math.max(0, mark.at + CHANGED_NOTE_MS - Date.now());
  } catch {
    return 0;
  }
}

/** Puts the new token in the session; false when there is no token or no signed-in session to update. */
export function swapToken(token: string | null): boolean {
  const session = getSession();
  if (!token || session?.mode !== 'api') return false;
  try {
    setSession({ ...session, token });
    return getSession()?.token === token;
  } catch {
    return false;
  }
}

export function ChangePasswordForm() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(() => changedNoteLeft() > 0);
  const [form, setForm] = useState<PasswordForm>(EMPTY);
  const [errors, setErrors] = useState<PasswordErrors>({});
  const [show, setShow] = useState(false);

  // The confirmation goes away by itself, also when the page stays open.
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => {
      markChanged(false);
      setDone(false);
    }, changedNoteLeft() || CHANGED_NOTE_MS);
    return () => clearTimeout(timer);
  }, [done]);

  const save = useMutation({
    mutationFn: () => membersDs().changePassword(form.currentPassword, form.newPassword),
    onMutate: () => getSession(),
    onSuccess: ({ token, signInRequired }, _input, owner) => {
      // Someone else signed in (another tab) before the answer arrived: this token is not theirs.
      const current = getSession();
      if (owner && current && !sameUser(owner, current)) return;
      markChanged(true);
      if (signInRequired || !swapToken(token)) {
        markChanged(false);
        signOut();
        setSigninNotice(PASSWORD_CHANGED_SIGN_IN);
        void navigate({ to: '/login' });
        return;
      }
      setForm(EMPTY);
      setOpen(false);
      setDone(true);
    },
  });
  const fe = save.error instanceof ApiError ? save.error.fieldErrors : {};
  const err = (k: keyof PasswordForm) => errors[k] ?? fe[k];
  const wrongCurrent =
    save.error instanceof ApiError && save.error.codes.includes('CURRENT_PASSWORD_INVALID');
  const formLevel = save.error && !fe.currentPassword && !fe.newPassword ? errorMessage(save.error) : null;
  const set = (k: keyof PasswordForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        {done ? (
          <p role="status" className="text-sm font-medium text-positive">
            Password changed
          </p>
        ) : (
          <p className="text-sm text-muted">••••••••••</p>
        )}
        <Button
          size="sm"
          onClick={() => {
            markChanged(false);
            setDone(false);
            setOpen(true);
          }}
        >
          Change password
        </Button>
      </div>
    );
  }

  const field = (k: keyof PasswordForm, label: string, autoComplete: string, hint?: string) => (
    <div>
      <Label htmlFor={`pw-${k}`}>{label}</Label>
      <Input
        id={`pw-${k}`}
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        value={form[k]}
        aria-invalid={Boolean(err(k))}
        aria-describedby={err(k) ? `pw-${k}-error` : undefined}
        onChange={set(k)}
      />
      {hint && !err(k) ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
      <FieldError id={`pw-${k}-error`}>{err(k)}</FieldError>
    </div>
  );

  return (
    <form
      className="max-w-md space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const v = validatePasswordForm(form);
        setErrors(v);
        if (Object.keys(v).length) return;
        save.mutate();
      }}
    >
      {field('currentPassword', 'Current password', 'current-password')}
      {wrongCurrent ? (
        <p className="-mt-2 text-xs text-muted">
          Signed up with Google, or forgot it?{' '}
          <Link to="/forgot-password" className="text-primary hover:underline">
            Set a password by email
          </Link>
        </p>
      ) : null}
      {field('newPassword', 'New password', 'new-password', `At least ${PASSWORD_MIN} characters.`)}
      {field('confirmPassword', 'Confirm new password', 'new-password')}
      <label className="flex items-center gap-2 text-sm text-muted">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-primary hover:underline"
          onClick={() => setShow(!show)}
          aria-pressed={show}
        >
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}{' '}
          {show ? 'Hide passwords' : 'Show passwords'}
        </button>
      </label>
      <p className="text-xs text-muted">
        Changing it signs you out everywhere else. If you use two-step verification, you also sign in again
        here. API keys you made keep working.
      </p>
      {formLevel ? <FormAlert>{formLevel}</FormAlert> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          Save password
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setForm(EMPTY);
            setErrors({});
            save.reset();
            setOpen(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
