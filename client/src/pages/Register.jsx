import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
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
import { useRegistrationOptions } from '@/features/affiliate/useAffiliate';
import {
  LIMITS,
  checkBusinessName,
  checkEmail,
  checkFirstName,
  checkGstin,
  checkGstinMatchesPan,
  checkLastName,
  checkPan,
  checkNewPassword,
  checkPasswordConfirmation,
  checkWebsite,
} from '@/lib/fieldRules';
import { validateForm } from '@/lib/validateForm';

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
 * AFFILIATE: THIS PAGE IS THE ONLY PLACE TO APPLY.
 * ------------------------------------------------
 * Choosing Affiliate sends ONE request: `POST /auth/register` with an
 * `affiliateApplication`. The server makes the customer account and a PENDING
 * application together (or neither), and grants NO affiliate role: that comes
 * with an administrator's approval. Applications are accepted only while a
 * Super Admin has the programme open (`GET /auth/registration-options`); while
 * it is closed the option still shows, says so, and cannot be submitted. The
 * server refuses it anyway.
 *
 * BUSINESS BUYER (Phase 3). While a Super Admin has business buyer verification
 * on (`b2bVerificationRequired`), choosing Business buyer asks for the legal
 * name, GSTIN and PAN and sends them as `businessApplication`. The server opens
 * a CUSTOMER account with a DRAFT application; the documents are added on the
 * account page, and wholesale buying opens when an administrator approves.
 * While it is off, Business buyer behaves exactly as before.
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
  const location = useLocation();
  // The page's own state as it arrived, put back if a sign-up is refused.
  const arrivedState = useRef(location.state);
  /**
   * Where a NEW account goes once it exists. The moment sign-up succeeds the
   * guest-only route around this page sends the now signed-in person on — to
   * `state.from` when there is one (GuestRoute, returnPath), otherwise to the
   * dashboard — and that can happen before this page's own navigate() lands.
   * Setting the destination first makes both agree.
   */
  const headFor = (pathname) =>
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: { ...location.state, from: { pathname }, fromUserId: null },
    });
  const registerSeller = useRegisterSeller();
  const registrationOptions = useRegistrationOptions();
  const affiliateOpen = registrationOptions.data?.affiliateRegistrationOpen === true;
  const businessVerification = registrationOptions.data?.b2bVerificationRequired === true;

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    // Checked here only; never sent.
    confirmPassword: '',
    role: ROLES.CUSTOMER,
    // Sent only when the account type is Vendor. The server validates both.
    businessName: '',
    sellerType: DEFAULT_SELLER_TYPE,
    // Sent only when the account type is Affiliate.
    displayName: '',
    website: '',
    // Sent only for Business buyer while verification is required.
    legalName: '',
    gstin: '',
    pan: '',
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
  const isBusinessApplicant = form.role === ROLES.B2B_BUYER && businessVerification;
  // Affiliate, chosen while applications are closed (or not yet known).
  const affiliateUnavailable = isAffiliate && !affiliateOpen;

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    // A second press while the first request is in flight does nothing.
    if (isSubmitting) return;
    if (affiliateUnavailable) return;

    /**
     * The same rules the server applies (lib/fieldRules.js is a byte-for-byte
     * copy of the server's), checked before anything is sent. The server
     * still checks everything; this only saves a round trip and shows every
     * problem at once.
     */
    const { errors, values } = validateForm({
      firstName: checkFirstName(form.firstName),
      lastName: checkLastName(form.lastName),
      email: checkEmail(form.email),
      password: checkNewPassword(form.password),
      confirmPassword: checkPasswordConfirmation(form.password, form.confirmPassword),
      ...(isVendor && { businessName: checkBusinessName(form.businessName) }),
      ...(isAffiliate && {
        displayName: checkBusinessName(form.displayName, { label: 'Display name', ...LIMITS.displayName }),
        website: checkWebsite(form.website),
      }),
      ...(isBusinessApplicant && (() => {
        const gstin = checkGstin(form.gstin);
        const pan = checkPan(form.pan);
        return {
          legalName: checkBusinessName(form.legalName, { label: 'Legal business name' }),
          gstin: gstin.error ? gstin : { value: gstin.value, error: checkGstinMatchesPan(gstin.value, pan.value) },
          pan,
        };
      })()),
    });
    if (Object.keys(errors).length > 0) {
      setFormError(null);
      setFieldErrors(errors);
      return;
    }

    setFormError(null);
    setFieldErrors({});
    setEmailTaken(false);
    setProfileStepFailed(false);
    setIsSubmitting(true);

    let accountCreated = false;

    try {
      const { sellerType, role } = form;
      const identity = {
        firstName: values.firstName,
        lastName: values.lastName,
        email: values.email,
        password: values.password,
      };

      if (isAffiliate) {
        headFor('/affiliate');
        // One request: the account and its PENDING application, together.
        await register({
          ...identity,
          role: ROLES.CUSTOMER,
          affiliateApplication: {
            displayName: values.displayName,
            ...(values.website && { website: values.website }),
          },
        });
        navigate('/affiliate', { replace: true });
        return;
      }

      if (isBusinessApplicant) {
        headFor('/account/business-buyer');
        // One request: a customer account and a DRAFT application, together.
        await register({
          ...identity,
          role: ROLES.B2B_BUYER,
          businessApplication: { legalName: values.legalName, gstin: values.gstin, pan: values.pan },
        });
        navigate('/account/business-buyer', { replace: true });
        return;
      }

      // VENDOR is never sent to /auth/register — see the header. It is granted
      // by the route that creates the seller profile.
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
        businessName: values.businessName,
        sellerType,
      });
      navigate('/vendor', { replace: true });
    } catch (error) {
      // Refused: no account, so no destination either (see headFor).
      if (isAffiliate || isBusinessApplicant) {
        navigate(`${location.pathname}${location.search}`, { replace: true, state: arrivedState.current });
      }
      setFieldErrors(error.fieldErrors ?? {});
      setFormError(error.message);
      setProfileStepFailed(accountCreated);
      // Only this one status, and only from the server. Guessing from the
      // message text would break the moment the wording changes, and treating
      // any failure as "already registered" would send someone to a sign-in
      // page over what was really a network error.
      setEmailTaken(!accountCreated && error.status === 409);
      // The switch may have been turned off while the form was open.
      if (isAffiliate) registrationOptions.refetch();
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
                  <Link to="/vendor" className="font-medium underline">
                    finish setting up selling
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
              maxLength={LIMITS.firstName.max}
              required
            />
            <Input
              label="Last name"
              name="lastName"
              autoComplete="family-name"
              value={form.lastName}
              onChange={handleChange}
              error={fieldErrors.lastName}
              maxLength={LIMITS.lastName.max}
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
            maxLength={LIMITS.email.max}
            required
          />

          <PasswordInput
            label="Password"
            name="password"
            autoComplete="new-password"
            value={form.password}
            onChange={handleChange}
            error={fieldErrors.password}
            hint="8 to 64 characters, with an uppercase letter, a lowercase letter and a number."
            maxLength={LIMITS.password.max}
            required
          />

          <PasswordInput
            label="Confirm password"
            name="confirmPassword"
            autoComplete="new-password"
            value={form.confirmPassword}
            onChange={handleChange}
            error={fieldErrors.confirmPassword}
            maxLength={LIMITS.password.max}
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
            Affiliate: while applications are closed, say so plainly instead of
            showing a form the server would refuse. Opened by a Super Admin.
          */}
          {affiliateUnavailable && (
            <Alert tone="warning" title="Affiliate registration is currently unavailable">
              {registrationOptions.isPending
                ? 'Checking whether applications are open…'
                : 'We are not accepting affiliate applications right now. Please check again later, or create a customer account.'}
            </Alert>
          )}

          {isAffiliate && affiliateOpen && (
            <>
              <Input
                label="Display name"
                name="displayName"
                value={form.displayName}
                onChange={handleChange}
                error={fieldErrors['affiliateApplication.displayName'] ?? fieldErrors.displayName}
                hint="How you are identified in the programme."
                maxLength={LIMITS.displayName.max}
                required
              />
              <Input
                label="Website or channel"
                name="website"
                value={form.website}
                onChange={handleChange}
                error={fieldErrors['affiliateApplication.website'] ?? fieldErrors.website}
                placeholder="https://"
                hint="Optional."
                maxLength={LIMITS.website.max}
              />
              <p className="text-xs text-muted">
                Your application is reviewed by our team. Affiliate features open once it is approved.
              </p>
            </>
          )}

          {isBusinessApplicant && (
            <>
              <Input
                label="Legal business name"
                name="legalName"
                value={form.legalName}
                onChange={handleChange}
                error={fieldErrors['businessApplication.legalName'] ?? fieldErrors.legalName}
                maxLength={LIMITS.businessName.max}
                required
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="GSTIN"
                  name="gstin"
                  value={form.gstin}
                  onChange={handleChange}
                  error={fieldErrors['businessApplication.gstin'] ?? fieldErrors.gstin}
                  maxLength={15}
                  autoCapitalize="characters"
                  required
                />
                <Input
                  label="PAN"
                  name="pan"
                  value={form.pan}
                  onChange={handleChange}
                  error={fieldErrors['businessApplication.pan'] ?? fieldErrors.pan}
                  maxLength={10}
                  autoCapitalize="characters"
                  required
                />
              </div>
              <p className="text-xs text-muted">
                Next, upload your PAN card and GST certificate from your account page. Wholesale buying
                opens once our team approves your application.
              </p>
            </>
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
                maxLength={LIMITS.businessName.max}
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

          <Button
            type="submit"
            size="lg"
            isLoading={isSubmitting}
            disabled={affiliateUnavailable}
            fullWidth
          >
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
