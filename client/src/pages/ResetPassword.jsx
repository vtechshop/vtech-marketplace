import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { resetPassword } from '@/features/auth/auth.api';
import { LIMITS, checkNewPassword, checkPasswordConfirmation } from '@/lib/fieldRules';

/**
 * Choose a new password, using the token from the emailed link.
 *
 * The token is read from the query string and never stored — not in state that
 * outlives the page, not in localStorage, and not put back into the URL after
 * submission. It is a live credential for as long as it is unspent, and the
 * address bar is the one place on this screen that a person screenshots.
 *
 * On success this navigates to /login rather than signing anybody in. The
 * server deliberately issues no session here: the reset revoked every existing
 * one precisely because one of them might not have belonged to the account's
 * owner, and handing out a fresh session to whoever redeemed the link would
 * put one of them straight back.
 */
export function ResetPassword() {
  useDocumentTitle('Choose a new password');

  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const token = searchParams.get('token') ?? '';

  const [form, setForm] = useState({ newPassword: '', confirmPassword: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    setFormError(null);
    setFieldErrors({});

    /**
     * The server's password rule (lib/fieldRules.js), checked before sending.
     *
     * The confirmation is checked here and nowhere else: it is a typo guard
     * for the person typing, not a security control, so the server never sees
     * it. There is nothing for it to verify that it does not already know.
     */
    const passwordError = checkNewPassword(form.newPassword).error;
    const mismatch = checkPasswordConfirmation(form.newPassword, form.confirmPassword);
    if (passwordError || mismatch) {
      setFieldErrors({ newPassword: passwordError ?? undefined, confirmPassword: mismatch ?? undefined });
      return;
    }

    setIsSubmitting(true);

    try {
      await resetPassword({ token, newPassword: form.newPassword });
      navigate('/login', {
        replace: true,
        state: { notice: 'Your password has been updated. Please sign in.' },
      });
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  /**
   * No token in the URL at all — someone opened /reset-password directly, or a
   * mail client mangled the link. Say so plainly instead of showing a form that
   * cannot possibly succeed.
   */
  if (!token) {
    return (
      <AuthLayout>
        <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
          <header>
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
              This link is not complete
            </h1>
          </header>
          <Alert tone="danger">
            The reset link is missing its token. Copy the whole link from the email, or request a
            new one.
          </Alert>
          <p className="text-sm text-muted">
            <Link to="/forgot-password" className="font-semibold">
              Request a new reset link
            </Link>
          </p>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
        <header>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            Choose a new password
          </h1>
          <p className="mt-1.5 text-sm text-muted">
            Signing in on your other devices will need the new password.
          </p>
        </header>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {formError && <Alert tone="danger">{formError}</Alert>}

          <PasswordInput
            label="New password"
            name="newPassword"
            autoComplete="new-password"
            value={form.newPassword}
            onChange={handleChange}
            error={fieldErrors.newPassword}
            hint="8 to 64 characters, with an uppercase letter, a lowercase letter and a number."
            maxLength={LIMITS.password.max}
            required
          />

          <PasswordInput
            label="Confirm new password"
            name="confirmPassword"
            autoComplete="new-password"
            value={form.confirmPassword}
            onChange={handleChange}
            error={fieldErrors.confirmPassword}
            required
          />

          <Button type="submit" size="lg" isLoading={isSubmitting} fullWidth>
            Update password
          </Button>
        </form>

        <p className="text-sm text-muted">
          <Link to="/forgot-password" className="font-semibold">
            Request a new reset link
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}

export default ResetPassword;
