import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { api, ApiError } from '../../src/api/client';
import { useRegistrationOptions } from '../../src/features/affiliate/useAffiliate';
import { Alert, AppText, Button, Input, Select, colors, spacing, KeyboardScreen, PasswordInput } from '../../src/ui';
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
} from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';

/**
 * ==========================================================================
 *  CREATE AN ACCOUNT — `client/src/pages/Register.jsx`
 * ==========================================================================
 *
 * The same form as the website: who you are, and which kind of account.
 *
 * ---------------------------------------------------------------------------
 * VENDOR AND AFFILIATE ARE OFFERED, AND NEITHER IS CLAIMED
 * ---------------------------------------------------------------------------
 * `POST /auth/register` accepts CUSTOMER and B2B_BUYER and refuses everything
 * else with a 422 — ADMIN above all, which is not on this list and cannot be
 * obtained by editing it. Selling and promoting are not roles somebody picks:
 * each is a PROFILE an administrator reviews.
 *
 * So choosing Vendor registers an ordinary CUSTOMER account and then calls
 * `POST /vendor/register`, which creates the profile and grants the role
 * together, leaving the application PENDING. VENDOR is never sent to
 * `/auth/register`.
 *
 * AFFILIATE: THIS SCREEN IS THE ONLY PLACE TO APPLY. One request —
 * `POST /auth/register` with an `affiliateApplication` — makes the customer
 * account and a PENDING application together, with NO affiliate role (that
 * comes with an administrator's approval). Applications are accepted only
 * while a Super Admin has the programme open (`GET /auth/registration-options`);
 * while it is closed the option still shows, says so, and cannot be submitted.
 *
 * BUSINESS BUYER (Phase 3). While a Super Admin has verification on
 * (`b2bVerificationRequired`), Business buyer asks for the legal name, GSTIN
 * and PAN and sends `businessApplication`: a CUSTOMER account with a DRAFT
 * application, finished (documents) on the account screen. Off: as before.
 *
 * ---------------------------------------------------------------------------
 * TWO STEPS CAN HALF-SUCCEED
 * ---------------------------------------------------------------------------
 * If the account is created and the profile step is refused, the person is
 * signed in. Submitting again would only earn "that email is taken", so the way
 * out offered is the workspace, where the application can be finished.
 */

/**
 * `constants/roles.js` `REGISTRATION_ACCOUNT_TYPES`, with the website's words.
 */
const ACCOUNT_TYPES = [
  { value: 'CUSTOMER', label: 'Customer', detail: 'Shop and track your orders.' },
  { value: 'B2B_BUYER', label: 'Business buyer', detail: 'Buy at wholesale terms and request quotes.' },
  { value: 'VENDOR', label: 'Vendor', detail: 'Sell to both retail and business buyers.' },
  { value: 'AFFILIATE', label: 'Affiliate', detail: 'Promote listings and earn commission.' },
];

/** `constants/seller.js` — the server's `SELLER_TYPES`, which `registerSellerSchema` validates against. */
const SELLER_TYPES = [
  { value: 'MANUFACTURER', label: 'Manufacturer' },
  { value: 'SUPPLIER', label: 'Supplier' },
  { value: 'WHOLESALER', label: 'Wholesaler' },
  { value: 'DISTRIBUTOR', label: 'Distributor' },
  { value: 'RETAILER', label: 'Retailer' },
  { value: 'BRAND', label: 'Brand' },
  { value: 'BUSINESS_SELLER', label: 'Business seller' },
  { value: 'OTHER', label: 'Other' },
];

/** Creates the SellerProfile as PENDING and grants VENDOR, in one transaction. */
const VENDOR_REGISTER = '/vendor/register';

export default function RegisterScreen() {
  const router = useRouter();
  const { signUp, refreshProfile } = useAuth();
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
    role: 'CUSTOMER',
    // Sent only when the account type is Vendor. The server validates both.
    businessName: '',
    sellerType: 'RETAILER',
    // Sent only when the account type is Affiliate.
    displayName: '',
    website: '',
    // Sent only for Business buyer while verification is required.
    legalName: '',
    gstin: '',
    pan: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /** The address already has an account: the way out is signing in, not this form. */
  const [emailTaken, setEmailTaken] = useState(false);
  /** The account exists and the seller profile does not. */
  const [profileStepFailed, setProfileStepFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isVendor = form.role === 'VENDOR';
  const isAffiliate = form.role === 'AFFILIATE';
  const isBusinessApplicant = form.role === 'B2B_BUYER' && businessVerification;
  // Affiliate, chosen while applications are closed (or not yet known).
  const affiliateUnavailable = isAffiliate && !affiliateOpen;

  const set = (key: keyof typeof form) => (value: string) => {
    setForm((previous) => ({ ...previous, [key]: value }));
    setFieldErrors((previous) => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };

  const onSubmit = async () => {
    // A second tap while the first request is in flight does nothing.
    if (submitting || affiliateUnavailable) return;

    /**
     * The server's own rules — `src/lib/fieldRules.js` is a byte-for-byte copy
     * of the server's and the website's — checked before anything is sent, so
     * every problem shows at once. The server checks everything again.
     */
    const { errors, values } = validateForm({
      firstName: checkFirstName(form.firstName),
      lastName: checkLastName(form.lastName),
      email: checkEmail(form.email),
      password: checkNewPassword(form.password),
      confirmPassword: checkPasswordConfirmation(form.password, form.confirmPassword),
      ...(isVendor ? { businessName: checkBusinessName(form.businessName) } : {}),
      ...(isAffiliate
        ? {
            displayName: checkBusinessName(form.displayName, { label: 'Display name', ...LIMITS.displayName }),
            website: checkWebsite(form.website),
          }
        : {}),
      ...(isBusinessApplicant
        ? (() => {
            const gstin = checkGstin(form.gstin);
            const pan = checkPan(form.pan);
            return {
              legalName: checkBusinessName(form.legalName, { label: 'Legal business name' }),
              gstin: gstin.error ? gstin : { value: gstin.value, error: checkGstinMatchesPan(gstin.value, pan.value) },
              pan,
            };
          })()
        : {}),
    });
    if (Object.keys(errors).length > 0) {
      setError(null);
      setFieldErrors(errors);
      return;
    }

    setError(null);
    setFieldErrors({});
    setEmailTaken(false);
    setProfileStepFailed(false);
    setSubmitting(true);

    let accountCreated = false;

    try {
      const identity = {
        firstName: values.firstName,
        lastName: values.lastName,
        email: values.email,
        password: values.password,
      };

      if (isAffiliate) {
        // One request: the account and its PENDING application, together.
        await signUp({
          ...identity,
          role: 'CUSTOMER',
          affiliateApplication: {
            displayName: values.displayName,
            ...(values.website ? { website: values.website } : {}),
          },
        });
        router.replace('/affiliate' as never);
        return;
      }

      if (isBusinessApplicant) {
        // One request: a customer account and a DRAFT application, together.
        await signUp({
          ...identity,
          role: 'B2B_BUYER',
          businessApplication: { legalName: values.legalName, gstin: values.gstin, pan: values.pan },
        });
        router.replace('/account/business-buyer' as never);
        return;
      }

      // VENDOR is never sent to /auth/register — see the header. It is granted
      // by the route that creates the seller profile.
      await signUp({ ...identity, role: isVendor ? 'CUSTOMER' : form.role });
      accountCreated = true;

      if (!isVendor) {
        router.replace('/(tabs)');
        return;
      }

      await api.post(VENDOR_REGISTER, {
        businessName: values.businessName,
        sellerType: form.sellerType,
      });

      // The role was just granted, so the session's copy of the account is out
      // of date. Best effort: the workspace reads the server again regardless.
      await refreshProfile().catch(() => {});
      router.replace('/vendor' as never);
    } catch (caught) {
      const apiError = caught as ApiError;
      setFieldErrors(
        Object.fromEntries(
          (apiError.fieldErrors ?? []).map((f) => [f.field.replace('body.', ''), f.message]),
        ),
      );
      setError(apiError.message);
      setProfileStepFailed(accountCreated);
      /**
       * The account exists, so the person is signed in — and the app's
       * navigation gate takes a signed-in person off the sign-up screens the
       * moment that happens, which can be before this refusal arrives. So the
       * way out is not left to an alert on a screen that may already be gone:
       * they are taken to where the application is finished, which asks the
       * server again and shows its answer there.
       */
      if (accountCreated) {
        router.replace('/vendor/onboarding' as never);
      }
      // The switch may have been turned off while the form was open.
      if (isAffiliate) void registrationOptions.refetch();
      // Only this one status, and only from the server. Guessing from the
      // message would send somebody to sign in over what was a network error.
      setEmailTaken(!accountCreated && apiError.status === 409);
    } finally {
      setSubmitting(false);
    }
  };

  // Everything filled in. Whether it is VALID is checked on submit, with messages.
  const complete =
    Boolean(form.firstName.trim() && form.lastName.trim() && form.email.trim()) &&
    Boolean(form.password && form.confirmPassword) &&
    (!isVendor || form.businessName.trim().length > 0) &&
    (!isAffiliate || (affiliateOpen && form.displayName.trim().length > 0)) &&
    (!isBusinessApplicant || Boolean(form.legalName.trim() && form.gstin.trim() && form.pan.trim()));

  const accountType = ACCOUNT_TYPES.find((type) => type.value === form.role);

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <ScrollView
        contentContainerStyle={{ padding: spacing.xl, gap: spacing.md, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ marginBottom: spacing.lg }}>
          <AppText variant="display" accessibilityRole="header">
            Create your account
          </AppText>
          <AppText variant="body" color={colors.muted}>
            One account, whether you are buying for yourself or for a business.
          </AppText>
        </View>

        {error ? (
          <Alert tone="danger" testID="register-error">
            <AppText variant="small" color={colors.inkSoft}>
              {error}
            </AppText>
            {profileStepFailed ? (
              <>
                <AppText variant="small" color={colors.inkSoft}>
                  Your account was created and you are signed in.
                </AppText>
                <Button
                  title="Finish setting up selling"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  onPress={() => router.replace('/vendor/onboarding' as never)}
                  testID="register-finish-profile"
                />
              </>
            ) : null}
            {emailTaken ? (
              <View style={{ gap: spacing.sm, marginTop: spacing.xs }}>
                <Button
                  title="Sign in instead"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  onPress={() =>
                    router.replace({ pathname: '/(auth)/login', params: { email: form.email.trim() } })
                  }
                  testID="register-sign-in-instead"
                />
                <Button
                  title="Reset your password"
                  variant="ghost"
                  size="sm"
                  fullWidth={false}
                  onPress={() => router.push('/(auth)/forgot-password')}
                  testID="register-reset-password"
                />
              </View>
            ) : null}
          </Alert>
        ) : null}

        <Input
          label="First name"
          value={form.firstName}
          onChangeText={set('firstName')}
          error={fieldErrors.firstName}
          maxLength={LIMITS.firstName.max}
          autoComplete="given-name"
          editable={!profileStepFailed}
          testID="register-firstName"
        />
        <Input
          label="Last name"
          value={form.lastName}
          onChangeText={set('lastName')}
          error={fieldErrors.lastName}
          maxLength={LIMITS.lastName.max}
          autoComplete="family-name"
          editable={!profileStepFailed}
          testID="register-lastName"
        />
        <Input
          label="Email"
          value={form.email}
          onChangeText={set('email')}
          error={fieldErrors.email}
          maxLength={LIMITS.email.max}
          placeholder="you@example.com"
          autoCapitalize="none"
          keyboardType="email-address"
          autoComplete="email"
          textContentType="emailAddress"
          editable={!profileStepFailed}
          testID="register-email"
        />
        <PasswordInput
          label="Password"
          value={form.password}
          onChangeText={set('password')}
          error={fieldErrors.password}
          hint="8 to 64 characters, with an uppercase letter, a lowercase letter and a number."
          maxLength={LIMITS.password.max}
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          editable={!profileStepFailed}
          testID="register-password"
        />
        <PasswordInput
          label="Confirm password"
          value={form.confirmPassword}
          onChangeText={set('confirmPassword')}
          error={fieldErrors.confirmPassword}
          maxLength={LIMITS.password.max}
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          editable={!profileStepFailed}
          testID="register-confirmPassword"
        />

        <View>
          <Select
            label="Account type"
            value={form.role}
            options={ACCOUNT_TYPES}
            onChange={set('role')}
            testID="register-role"
          />
          {fieldErrors.role ? (
            <AppText variant="caption" color={colors.danger}>
              {fieldErrors.role}
            </AppText>
          ) : accountType ? (
            <AppText variant="caption" color={colors.muted}>
              {accountType.detail}
            </AppText>
          ) : null}
        </View>

        {/* Affiliate while applications are closed: say so, ask for nothing. */}
        {affiliateUnavailable ? (
          <Alert tone="warning" title="Affiliate registration is currently unavailable" testID="register-affiliate-unavailable">
            {registrationOptions.isPending
              ? 'Checking whether applications are open…'
              : 'We are not accepting affiliate applications right now. Please check again later, or create a customer account.'}
          </Alert>
        ) : null}

        {isBusinessApplicant ? (
          <>
            <Input
              label="Legal business name"
              value={form.legalName}
              onChangeText={set('legalName')}
              error={fieldErrors['businessApplication.legalName'] ?? fieldErrors.legalName}
              maxLength={LIMITS.businessName.max}
              testID="register-legalName"
            />
            <Input
              label="GSTIN"
              value={form.gstin}
              onChangeText={set('gstin')}
              error={fieldErrors['businessApplication.gstin'] ?? fieldErrors.gstin}
              autoCapitalize="characters"
              maxLength={15}
              testID="register-gstin"
            />
            <Input
              label="PAN"
              value={form.pan}
              onChangeText={set('pan')}
              error={fieldErrors['businessApplication.pan'] ?? fieldErrors.pan}
              autoCapitalize="characters"
              maxLength={10}
              testID="register-pan"
            />
            <AppText variant="caption" color={colors.muted}>
              Next, upload your PAN card and GST certificate from your account. Wholesale buying opens once our
              team approves your application.
            </AppText>
          </>
        ) : null}

        {isAffiliate && affiliateOpen ? (
          <>
            <Input
              label="Display name"
              value={form.displayName}
              onChangeText={set('displayName')}
              error={fieldErrors['affiliateApplication.displayName'] ?? fieldErrors.displayName}
              maxLength={LIMITS.displayName.max}
              hint="How you are identified in the programme."
              testID="register-displayName"
            />
            <Input
              label="Website or channel"
              value={form.website}
              onChangeText={set('website')}
              error={fieldErrors['affiliateApplication.website'] ?? fieldErrors.website}
              maxLength={LIMITS.website.max}
              placeholder="https://"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              hint="Optional."
              testID="register-website"
            />
            <AppText variant="caption" color={colors.muted}>
              Your application is reviewed by our team. Affiliate features open once it is approved.
            </AppText>
          </>
        ) : null}

        {/* The only two fields `registerSellerSchema` requires. The rest is onboarding's. */}
        {isVendor ? (
          <>
            <Input
              label="Business name"
              value={form.businessName}
              onChangeText={set('businessName')}
              error={fieldErrors.businessName}
              maxLength={LIMITS.businessName.max}
              testID="register-businessName"
            />
            <View>
              <Select
                label="Seller type"
                value={form.sellerType}
                options={SELLER_TYPES}
                onChange={set('sellerType')}
                testID="register-sellerType"
              />
              {fieldErrors.sellerType ? (
                <AppText variant="caption" color={colors.danger}>
                  {fieldErrors.sellerType}
                </AppText>
              ) : null}
            </View>
          </>
        ) : null}

        <View style={{ marginTop: spacing.sm }}>
          <Button
            title="Create account"
            onPress={() => void onSubmit()}
            loading={submitting}
            // Once the account exists this form cannot succeed again; the alert
            // above carries the way forward.
            disabled={!complete || profileStepFailed}
            testID="register-submit"
          />
        </View>

        <Button
          title="Already registered? Sign in"
          variant="ghost"
          onPress={() => router.replace('/(auth)/login')}
          testID="register-to-login"
        />
      </ScrollView>
    </KeyboardScreen>
  );
}
