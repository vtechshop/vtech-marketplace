import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { useAuth } from '@/features/auth/useAuth';
import { changePassword } from '@/features/auth/auth.api';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';

/**
 * Change your password.
 *
 * The endpoint (`PATCH /auth/change-password`) has existed all along and no
 * screen ever called it: somebody who knew their password and wanted a new one
 * had to pretend to have forgotten it.
 *
 * WHAT HAPPENS ON SUCCESS, AND WHY THE PAGE SENDS YOU TO SIGN IN
 * --------------------------------------------------------------
 * The server ends EVERY session when a password changes — this one included.
 * That is the point of it: whoever else knew the old password is signed out
 * too. So the page does not pretend the session survived. It ends it here as
 * well and hands over to the sign-in page, saying why.
 *
 * WHAT THE CHECKS BELOW ARE FOR
 * -----------------------------
 * They are the server's own rules (8 to 128 characters, a letter, a number,
 * different from the current one), repeated so a slip is caught before a
 * request is made. They decide nothing: the server validates the same request
 * again and its answer is the one shown. The confirmation field is a typo
 * guard and is never sent.
 *
 * NOTHING IS KEPT. The three values live in this component's state and are
 * cleared the moment they are no longer needed. They are not written to
 * storage, not put in the URL, and not logged.
 */

const EMPTY = { currentPassword: '', newPassword: '', confirmPassword: '' };

/** The server's password rule, in the server's words. First failure only. */
function passwordProblem(value) {
  if (value.length < 8) return 'Password must be at least 8 characters';
  if (value.length > 128) return 'Password must be at most 128 characters';
  if (!/[a-zA-Z]/.test(value)) return 'Password must contain at least one letter';
  if (!/\d/.test(value)) return 'Password must contain at least one number';
  return null;
}

function validate(form) {
  const errors = {};

  if (!form.currentPassword) errors.currentPassword = 'Current password is required';

  const problem = passwordProblem(form.newPassword);
  if (problem) {
    errors.newPassword = problem;
  } else if (form.currentPassword && form.newPassword === form.currentPassword) {
    errors.newPassword = 'New password must be different from the current password';
  }

  if (form.confirmPassword !== form.newPassword) errors.confirmPassword = 'Both passwords must match';

  return errors;
}

export function Security() {
  useDocumentTitle('Password and security');

  const { user, endSession } = useAuth();

  const [form, setForm] = useState(EMPTY);
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    // A corrected field stops being wrong as soon as it is touched.
    setFieldErrors((current) => (current[name] ? { ...current, [name]: undefined } : current));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    setFormError(null);

    const problems = validate(form);
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) return;

    setIsSubmitting(true);

    try {
      // Exactly what the endpoint takes. The confirmation never leaves the page.
      await changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword });
    } catch (error) {
      setIsSubmitting(false);
      // The server names the field when a rule failed. A wrong current
      // password comes back as a refusal about one field, and is said there —
      // once, not again above the form.
      if (error.code === 'INVALID_CREDENTIALS') {
        setFieldErrors({ currentPassword: error.message });
        return;
      }
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
      return;
    }

    // Changed. The values are no longer needed anywhere.
    setForm(EMPTY);

    // The server has ended every session, this one included. Drop it here too;
    // the route guard sends the visitor to sign in, carrying the reason.
    endSession('Your password has been changed. Please sign in with your new password.');
  };

  return (
    <Container size="form" className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Password and security
        </h1>
        <p className="mt-1 text-sm text-muted">
          Change the password for {user?.email ?? 'your account'}.
        </p>
      </header>

      <Card>
        <Card.Header
          title="Change password"
          description="You will be signed out everywhere, including here, and asked to sign in again."
        />
        <form onSubmit={handleSubmit} noValidate autoComplete="off">
          <Card.Body className="flex flex-col gap-4">
            {formError && <Alert tone="danger">{formError}</Alert>}

            <PasswordInput
              label="Current password"
              name="currentPassword"
              autoComplete="current-password"
              value={form.currentPassword}
              onChange={handleChange}
              error={fieldErrors.currentPassword}
              required
            />

            <PasswordInput
              label="New password"
              name="newPassword"
              autoComplete="new-password"
              value={form.newPassword}
              onChange={handleChange}
              error={fieldErrors.newPassword}
              hint="8 to 128 characters, with at least one letter and one number."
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
          </Card.Body>

          <Card.Footer className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Link to="/account/profile" className="text-sm font-semibold text-muted hover:text-ink">
              Back to your profile
            </Link>
            <Button type="submit" size="lg" isLoading={isSubmitting} className="w-full sm:w-auto">
              Change password
            </Button>
          </Card.Footer>
        </form>
      </Card>

      <p className="text-xs text-muted">
        Forgotten your current password?{' '}
        <Link to="/forgot-password" className="font-semibold">
          Reset it by email
        </Link>{' '}
        instead.
      </p>
    </Container>
  );
}

export default Security;
