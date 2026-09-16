import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { ROLES, ROLE_LABELS, ROLE_DESCRIPTIONS, SELF_ASSIGNABLE_ROLES } from '@/constants/roles';

/**
 * Account creation.
 *
 * The role picker offers only SELF_ASSIGNABLE_ROLES — ADMIN is absent here and
 * rejected by the backend schema too, so it cannot be obtained by editing this
 * form. One account type covers selling to both retail and business buyers;
 * there is no separate B2C/B2B seller signup.
 */
export function Register() {
  useDocumentTitle('Create account');

  const { register } = useAuth();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    role: ROLES.CUSTOMER,
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  /**
   * A refused registration and an already-registered one are different
   * problems for the person reading the alert. "An account with this email
   * already exists" is accurate but leaves them on a form that cannot succeed,
   * so the 409 carries a way out; every other failure keeps the plain message.
   */
  const [emailTaken, setEmailTaken] = useState(false);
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
    setEmailTaken(false);
    setIsSubmitting(true);

    try {
      await register(form);
      navigate('/dashboard', { replace: true });
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
      // Only this one status, and only from the server. Guessing from the
      // message text would break the moment the wording changes, and treating
      // any failure as "already registered" would send someone to a sign-in
      // page over what was really a network error.
      setEmailTaken(error.status === 409);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Container size="narrow">
      <Card>
        <Card.Header as="h1" title="Create your account" description="One account, any role." />
        <Card.Body>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
            {formError && (
              <Alert tone="danger">
                {formError}
                {/*
                  Sign in, and nothing else. Not "or reset your password":
                  there is no self-service reset in this platform, and offering
                  a recovery route that does not exist is worse than saying
                  nothing at all.
                */}
                {emailTaken && (
                  <>
                    {'. '}
                    <Link
                      to="/login"
                      state={{ email: form.email }}
                      className="font-medium underline"
                    >
                      Sign in instead
                    </Link>
                    .
                  </>
                )}
              </Alert>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                label="First name"
                name="firstName"
                autoComplete="given-name"
                value={form.firstName}
                onChange={handleChange}
                error={fieldErrors.firstName}
                required
              />
              <Input
                label="Last name"
                name="lastName"
                autoComplete="family-name"
                value={form.lastName}
                onChange={handleChange}
                error={fieldErrors.lastName}
                required
              />
            </div>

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
              autoComplete="new-password"
              value={form.password}
              onChange={handleChange}
              error={fieldErrors.password}
              hint="At least 8 characters, including a letter and a number."
              required
            />

            <Select
              label="Account type"
              name="role"
              value={form.role}
              onChange={handleChange}
              error={fieldErrors.role}
              hint={ROLE_DESCRIPTIONS[form.role]}
              options={SELF_ASSIGNABLE_ROLES.map((role) => ({
                value: role,
                label: ROLE_LABELS[role],
              }))}
            />

            <Button type="submit" isLoading={isSubmitting} fullWidth>
              Create account
            </Button>
          </form>
        </Card.Body>
        <Card.Footer className="text-center text-sm text-muted">
          Already registered? <Link to="/login">Sign in</Link>
        </Card.Footer>
      </Card>
    </Container>
  );
}

export default Register;
