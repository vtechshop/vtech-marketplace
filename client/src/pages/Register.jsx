import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  ROLES,
  ROLE_LABELS,
  ROLE_DESCRIPTIONS,
  REGISTRATION_ACCOUNT_TYPES,
} from '@/constants/roles';
import { SELLER_TYPES, DEFAULT_SELLER_TYPE } from '@/constants/seller';
import { useRegisterSeller } from '@/features/vendor/useVendor';

/**
 * Account creation.
 *
 * The picker offers REGISTRATION_ACCOUNT_TYPES. ADMIN is absent here and
 * rejected by the backend schema too, so it cannot be obtained by editing
 * this form.
 *
 * VENDOR IS OFFERED, BUT IT IS NOT CLAIMED.
 * -----------------------------------------
 * `POST /auth/register` refuses VENDOR with a 422, and that stays true: an
 * account holding the role with no SellerProfile behind it is the defect
 * `repair-legacy-vendor-roles.js` exists to clean up, and it also lost the
 * buying permissions a signup grants.
 *
 * So choosing Vendor registers an ordinary CUSTOMER account and then calls
 * `POST /vendor/register` - the one path that creates the profile and grants
 * the role in a single transaction. The same two steps `seed-demo.js` and the
 * server test helpers take, and the same seam the Sell page uses.
 *
 * One account type covers selling to both retail and business buyers; there is
 * no separate B2C/B2B seller signup.
 */
export function Register() {
  useDocumentTitle('Create account');

  const { register } = useAuth();
  const registerSeller = useRegisterSeller();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    role: ROLES.CUSTOMER,
    // Sent only when the account type is Vendor. The server validates both.
    businessName: '',
    sellerType: DEFAULT_SELLER_TYPE,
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
  /**
   * The account was created and the seller profile was not.
   *
   * A different problem from a failed registration: they are signed in, and
   * submitting again would earn a 409. The way out is the onboarding page.
   */
  const [sellerStepFailed, setSellerStepFailed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isVendor = form.role === ROLES.VENDOR;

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
    setSellerStepFailed(false);
    setIsSubmitting(true);

    let accountCreated = false;

    try {
      const { businessName, sellerType, role, ...identity } = form;

      // VENDOR is never sent to /auth/register - see the header.
      await register({ ...identity, role: isVendor ? ROLES.CUSTOMER : role });
      accountCreated = true;

      if (!isVendor) {
        navigate('/dashboard', { replace: true });
        return;
      }

      // The existing seam: creates the SellerProfile as PENDING, adds VENDOR
      // to this same account, and refreshes the session so the new
      // permissions apply without a reload.
      await registerSeller.mutateAsync({
        businessName: businessName.trim(),
        sellerType,
      });
      navigate('/vendor', { replace: true });
    } catch (error) {
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
      setSellerStepFailed(accountCreated);
      // Only this one status, and only from the server. Guessing from the
      // message text would break the moment the wording changes, and treating
      // any failure as "already registered" would send someone to a sign-in
      // page over what was really a network error.
      setEmailTaken(!accountCreated && error.status === 409);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Container size="narrow">
      <Card>
        <Card.Header title="Create your account" description="One account, any role." />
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
                {sellerStepFailed && (
                  <>
                    {'. Your account was created and you are signed in - '}
                    <Link to="/vendor" className="font-medium underline">
                      finish setting up selling
                    </Link>
                    .
                  </>
                )}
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
              options={REGISTRATION_ACCOUNT_TYPES.map((role) => ({
                value: role,
                label: ROLE_LABELS[role],
              }))}
            />

            {/*
              Shown only for Vendor, because these are the only two fields
              `registerSellerSchema` requires. The rest of the business
              details are filled in during onboarding, where there is room.
            */}
            {isVendor && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Business name"
                  name="businessName"
                  value={form.businessName}
                  onChange={handleChange}
                  error={fieldErrors.businessName}
                  required
                />
                <Select
                  label="Seller type"
                  name="sellerType"
                  value={form.sellerType}
                  onChange={handleChange}
                  error={fieldErrors.sellerType}
                  options={SELLER_TYPES}
                />
              </div>
            )}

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
