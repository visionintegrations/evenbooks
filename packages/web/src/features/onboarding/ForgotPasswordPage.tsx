import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { sendResetLink } from '@/data/engine/onboarding';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { AuthCard, describedBy, ErrorBanner, FormField } from './auth-layout';
import { forgotSchema, type ForgotValues } from './setup-logic';

/** `/forgot-password` and `/auth/send_reset_password`: ask for a reset link by email. */
export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ForgotValues>({ resolver: zodResolver(forgotSchema), defaultValues: { email: '' } });

  const onSubmit = handleSubmit(async ({ email }) => {
    setServerError(null);
    try {
      await sendResetLink(email);
      setSent(true);
    } catch (e) {
      if (e instanceof ApiError && e.fieldErrors.email) setError('email', { message: e.fieldErrors.email });
      else setServerError(errorMessage(e));
    }
  });

  const footer = (
    <Link to="/login" className="font-medium text-primary hover:underline">
      Back to sign in
    </Link>
  );

  if (sent) {
    return (
      <AuthCard title="Check your email" footer={footer}>
        <p role="status" className="text-sm">
          If an account uses that email, we sent a link to reset the password. It works for 1 hour.
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Reset your password"
      intro="Enter the email you sign in with and we’ll send you a link."
      footer={footer}
    >
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <FormField id="email" label="Email" error={errors.email?.message}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            {...describedBy('email', errors.email?.message)}
            {...register('email')}
          />
        </FormField>
        {serverError ? <ErrorBanner>{serverError}</ErrorBanner> : null}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? 'Sending…' : 'Send reset link'}
        </Button>
      </form>
    </AuthCard>
  );
}
