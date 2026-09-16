import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';

/**
 * Sign-in form.
 *
 * Also the reference pattern for every form in the app: local state, a single
 * submit handler, and server-side field errors mapped straight onto inputs via
 * `ApiRequestError.fieldErrors`. No form library needed at this size.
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
      await login(form);
      // Return the user to wherever ProtectedRoute intercepted them.
      navigate(location.state?.from?.pathname ?? '/dashboard', { replace: true });
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Container size="narrow">
      <Card>
        <Card.Header as="h1" title="Sign in" description="Access your marketplace account." />
        <Card.Body>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
            {formError && <Alert tone="danger">{formError}</Alert>}

            <Input
              label="Email"
              name="email"
              type="email"
              autoComplete="email"
              value={form.email}
              onChange={handleChange}
              error={fieldErrors.email}
              required
            />

            <Input
              label="Password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={form.password}
              onChange={handleChange}
              error={fieldErrors.password}
              required
            />

            <Button type="submit" isLoading={isSubmitting} fullWidth>
              Sign in
            </Button>
          </form>
        </Card.Body>
        <Card.Footer className="text-center text-sm text-muted">
          No account yet? <Link to="/register">Create one</Link>
        </Card.Footer>
      </Card>
    </Container>
  );
}

export default Login;
