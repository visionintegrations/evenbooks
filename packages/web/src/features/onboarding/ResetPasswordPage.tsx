import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { resetPassword } from '@/data/engine/onboarding';
import { useNoIndex } from '@/features/portal/public-layout';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { AuthCard, describedBy, ErrorBanner, FormField } from './auth-layout';
import { PASSWORD_MIN, resetSchema, type ResetValues } from './setup-logic';

const DEAD_LINK = ['TOKEN_INVALID', 'TOKEN_EXPIRED', 'USER_NOT_FOUND'];

/** `/auth/reset_password/$token`: the link from the reset email. */
export function ResetPasswordPage() {
  useNoIndex();
  const { token } = useParams({ strict: false }) as { token: string };
  const [state, setState] = useState<'form' | 'saved' | 'expired'>('form');
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ResetValues>({
    resolver: zodResolver(resetSchema),
    defaultValues: { password: '', confirm: '' },
  });

  const onSubmit = handleSubmit(async ({ password }) => {
    setServerError(null);
    try {
      await resetPassword(token, password);
      setState('saved');
    } catch (e) {
      if (e instanceof ApiError && e.codes.some((c) => DEAD_LINK.includes(c))) setState('expired');
      else if (e instanceof ApiError && e.fieldErrors.password)
        setError('password', { message: e.fieldErrors.password });
      else setServerError(errorMessage(e));
    }
  });

  if (state === 'saved') {
    return (
      <AuthCard title="Password saved">
        <p role="status" className="text-sm">
          Your new password is ready. Sign in with it.
        </p>
        <Button asChild variant="primary" size="lg" className="mt-5 w-full">
          <Link to="/login">Sign in</Link>
        </Button>
      </AuthCard>
    );
  }

  if (state === 'expired') {
    return (
      <AuthCard title="This link no longer works">
        <p className="text-sm">
          Reset links work once and for 1 hour. This one has expired or was already used.
        </p>
        <Button asChild variant="primary" size="lg" className="mt-5 w-full">
          <Link to="/forgot-password">Send a new link</Link>
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Choose a new password"
      footer={
        <Link to="/login" className="font-medium text-primary hover:underline">
          Back to sign in
        </Link>
      }
    >
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <FormField
          id="password"
          label="New password"
          error={errors.password?.message}
          hint={`At least ${PASSWORD_MIN} characters`}
        >
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            {...describedBy('password', errors.password?.message, true)}
            {...register('password')}
          />
        </FormField>
        <FormField id="confirm" label="Confirm password" error={errors.confirm?.message}>
          <Input
            id="confirm"
            type="password"
            autoComplete="new-password"
            {...describedBy('confirm', errors.confirm?.message)}
            {...register('confirm')}
          />
        </FormField>
        {serverError ? <ErrorBanner>{serverError}</ErrorBanner> : null}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Save password'}
        </Button>
      </form>
    </AuthCard>
  );
}
