import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/useAuth';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Input, Select } from '@/components/ui/Input';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { ROLES, ROLE_LABELS, ROLE_DESCRIPTIONS, REGISTRATION_ACCOUNT_TYPES } from '@/constants/roles';
import { SELLER_TYPES, DEFAULT_SELLER_TYPE } from '@/constants/seller';
import { useRegisterSeller } from '@/features/vendor/useVendor';
import { useRegisterAffiliate } from '@/features/affiliate/useAffiliate';

/**
 * Account creation.
 *
 * The picker offers REGISTRATION_ACCOUNT_TYPES — ADMIN is absent here and
 * rejected by the backend schema too, so it cannot be obtained by editing this
 * form. One account type covers selling to both retail and business buyers;
 * there is no separate B2C/B2B seller signup.
 *
 * VENDOR IS OFFERED, BUT IT IS NOT CLAIMED.
 * -----------------------------------------
 * `POST /auth/register` refuses VENDOR with a 422, and that stays true: an
 * account holding the role with no SellerProfile behind it is the defect
 * `repair-legacy-vendor-roles.js` exists to clean up, and it also lost the
 * buying permissions a signup grants.
 *
 * So choosing Vendor registers an ordinary CUSTOMER account and then calls
 * `POST /vendor/register` — the one path that creates the profile and grants
 * the role in a single transaction.
 *
 * AFFILIATE IS OFFERED ON THE SAME TERMS, AND ALSO NOT CLAIMED.
 * ------------------------------------------------------------
 * `/auth/register` refuses it too. Choosing Affiliate registers a customer and
 * then calls `POST /affiliate/register`, the one path that creates the
 * AffiliateProfile and grants the role together, leaving the application
 * PENDING for an administrator to review — which is the whole of the
 * programme's admission control, and exactly what claiming the role at signup
 * used to skip.
 *
 * The redesign changed the frame, grouped the name fields into their own block
 * and let the password show itself. The fields, the values they submit and the
 * roles on offer are untouched — the options still come from
 * REGISTRATION_ACCOUNT_TYPES rather than from a list typed out here, so this form
 * cannot drift from what the server will accept.
 */
export function Register() {
  useDocumentTitle('Create account');

  const { register } = useAuth();
  const navigate = useNavigate();
  const registerSeller = useRegisterSeller();
  const registerAffiliate = useRegisterAffiliate();

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    role: ROLES.CUSTOMER,
    // Sent only when the account type is Vendor. The server validates both.
    businessName: '',
    sellerType: DEFAULT_SELLER_TYPE,
    // Sent only when the account type is Affiliate.
    displayName: '',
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
  const [profileStepFailed, setProfileStepFailed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isVendor = form.role === ROLES.VENDOR;
  const isAffiliate = form.role === ROLES.AFFILIATE;
  const joinsAfterSignup = isVendor || isAffiliate;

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
    setProfileStepFailed(false);
    setIsSubmitting(true);

    let accountCreated = false;

    try {
      const { businessName, sellerType, displayName, role, ...identity } = form;

      // Neither VENDOR nor AFFILIATE is ever sent to /auth/register — see the
      // header. Both are granted by the route that creates their profile.
      await register({ ...identity, role: joinsAfterSignup ? ROLES.CUSTOMER : role });
      accountCreated = true;

      if (!joinsAfterSignup) {
        navigate('/dashboard', { replace: true });
        return;
      }

      if (isAffiliate) {
        // Creates the AffiliateProfile as PENDING, adds AFFILIATE to this same
        // account, and refreshes the session so the new permissions apply
        // without a reload. The referral code is issued server-side.
        await registerAffiliate.mutateAsync({ displayName: displayName.trim() });
        navigate('/affiliate', { replace: true });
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
      setProfileStepFailed(accountCreated);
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
              {/*
                The account exists and the seller profile does not: submitting
                again would earn a 409, so the way out is onboarding, not this
                form.
              */}
              {profileStepFailed && (
                <>
                  {'. Your account was created and you are signed in — '}
                  <Link
                    to={isAffiliate ? '/affiliate' : '/vendor'}
                    className="font-medium underline"
                  >
                    {isAffiliate ? 'finish joining the programme' : 'finish setting up selling'}
                  </Link>
                  .
                </>
              )}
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
            options={REGISTRATION_ACCOUNT_TYPES.map((role) => ({
              value: role,
              label: ROLE_LABELS[role],
            }))}
          />

          {/*
            Shown only for Affiliate, because `registerAffiliateSchema`
            requires nothing else. The website and promotion method are
            optional and are filled in on the affiliate profile afterwards.
          */}
          {isAffiliate && (
            <Input
              label="Display name"
              name="displayName"
              value={form.displayName}
              onChange={handleChange}
              error={fieldErrors.displayName}
              hint="How you are identified in the programme."
              required
            />
          )}

          {/*
            Shown only for Vendor, because these are the only two fields
            `registerSellerSchema` requires. The rest of the business details
            are filled in during onboarding, where there is room.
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
