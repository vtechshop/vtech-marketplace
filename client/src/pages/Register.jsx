import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Input, Select } from '@/components/ui/Input';
import { PasswordInput } from '@/components/ui/PasswordInput';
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
 *
 * The redesign changed the frame, grouped the name fields into their own block
 * and let the password show itself. The fields, the values they submit and the
 * roles on offer are untouched — the options still come from
 * SELF_ASSIGNABLE_ROLES rather than from a list typed out here, so this form
 * cannot drift from what the server will accept.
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
    <AuthLayout>
      <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
        <header>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Create your account</h1>
          <p className="mt-1.5 text-sm text-muted">
            One account, whether you are buying for yourself or for a business.
          </p>
        </header>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          {formError && (
            <Alert tone="danger">
              {formError}
              {/*
                Both routes out of "that address is taken" — sign in, or
                recover the password. Naming the reset here reveals nothing
                that is not already on the screen: registration answers 409
                for a taken address, so this branch only renders for someone
                who has already been told the account exists.
              */}
              {emailTaken && (
                <>
                  {'. '}
                  <Link to="/login" state={{ email: form.email }} className="font-medium underline">
                    Sign in instead
                  </Link>
                  {' or '}
                  <Link to="/forgot-password" className="font-medium underline">
                    reset your password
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
            placeholder="you@example.com"
            value={form.email}
            onChange={handleChange}
            error={fieldErrors.email}
            required
          />

          <PasswordInput
            label="Password"
            name="password"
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

          <Button type="submit" size="lg" isLoading={isSubmitting} fullWidth>
            Create account
          </Button>
        </form>

        <p className="text-sm text-muted">
          Already registered? <Link to="/login" className="font-semibold">
            Sign in
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}

export default Register;
