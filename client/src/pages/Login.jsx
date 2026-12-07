import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { returnPath } from '@/features/auth/returnPath';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Input } from '@/components/ui/Input';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';

/**
 * Sign-in form.
 *
 * Also the reference pattern for every form in the app: local state, a single
 * submit handler, and server-side field errors mapped straight onto inputs via
 * `ApiRequestError.fieldErrors`. No form library needed at this size.
 *
 * The redesign changed the frame around this form and the password field's
 * ability to show itself. What is submitted, where it goes afterwards and how
 * failures are reported are exactly as they were.
 */
export function Login() {
  useDocumentTitle('Sign in');

  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  /**
   * The email is carried over when registration turned someone away because
   * the address was already taken — they have typed it once already, and
   * asking for it again is how a small annoyance becomes an abandoned sign-in.
   */
  const [form, setForm] = useState({ email: location.state?.email ?? '', password: '' });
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
    setFormError(null);
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const signedIn = await login(form);
      // Return the user to wherever ProtectedRoute intercepted them — but only
      // if it was their own page (see returnPath).
      navigate(returnPath(location.state, signedIn), { replace: true });
    } catch (error) {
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
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Sign in</h1>
          <p className="mt-1.5 text-sm text-muted">
            Welcome back. Use the email address you registered with.
          </p>
        </header>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {/*
            Carried here by the reset page, which finishes by sending the person
            to sign in rather than signing them in itself. Without this the
            reset simply lands on a bare login form and gives no sign that it
            worked.
          */}
          {location.state?.notice && !formError && (
            <Alert tone="success">{location.state.notice}</Alert>
          )}
          {formError && <Alert tone="danger">{formError}</Alert>}

          <Input
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={form.email}
            onChange={handleChange}
            error={fieldErrors.email}
            required
          />

          <PasswordInput
            label="Password"
            name="password"
            autoComplete="current-password"
            value={form.password}
            onChange={handleChange}
            error={fieldErrors.password}
            required
          />

          <Button type="submit" size="lg" isLoading={isSubmitting} fullWidth>
            Sign in
          </Button>
        </form>

        <p className="text-sm text-muted">
          <Link to="/forgot-password" className="font-semibold">
            Forgot your password?
          </Link>
        </p>

        <p className="text-sm text-muted">
          No account yet? <Link to="/register" className="font-semibold">
            Create one
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}

export default Login;
