import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { forgotPassword } from '@/features/auth/auth.api';

/**
 * Request a password reset link.
 *
 * THE CONFIRMATION IS DELIBERATELY VAGUE.
 *
 * "If that address has an account, a link is on its way" reads like hedging and
 * is the entire security property of the screen: a message that said "sent" for
 * a registered address and "no such account" for an unregistered one would turn
 * this form into a way to test whether any given person has an account here.
 * The server already answers identically either way — this only avoids undoing
 * that in the UI.
 */
export function ForgotPassword() {
  useDocumentTitle('Reset your password');

  const [email, setEmail] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      await forgotPassword({ email });
      setSubmitted(true);
    } catch (error) {
      // A failure here is a malformed address or a rate limit — never "no such
      // account", which the server does not report.
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
        <header>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            Reset your password
          </h1>
          <p className="mt-1.5 text-sm text-muted">
            Enter the email address you registered with and we will send you a link to choose a new
            password.
          </p>
        </header>

        {submitted ? (
          <>
            <Alert tone="success">
              If that email address has an account, a reset link is on its way. The link works once
              and expires in 30 minutes.
            </Alert>
            <p className="text-sm text-muted">
              Nothing arrived? Check the spam folder, then{' '}
              <button
                type="button"
                className="font-semibold underline"
                onClick={() => setSubmitted(false)}
              >
                try a different address
              </button>
              .
            </p>
          </>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
            {formError && <Alert tone="danger">{formError}</Alert>}

            <Input
              label="Email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setFieldErrors({});
              }}
              error={fieldErrors.email}
              required
            />

            <Button type="submit" size="lg" isLoading={isSubmitting} fullWidth>
              Send reset link
            </Button>
          </form>
        )}

        <p className="text-sm text-muted">
          Remembered it?{' '}
          <Link to="/login" className="font-semibold">
            Back to sign in
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}

export default ForgotPassword;
