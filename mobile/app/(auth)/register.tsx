import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { api, ApiError } from '../../src/api/client';
import { ENDPOINTS } from '../../src/api/endpoints';
import { AFFILIATE_PROGRAMME_OPEN } from '../../src/features/affiliate/programme';
import { Alert, AppText, Button, Input, Select, colors, spacing, KeyboardScreen, PasswordInput } from '../../src/ui';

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
 * So choosing Vendor or Affiliate registers an ordinary CUSTOMER account and
 * then calls the one route that creates the profile and grants the role
 * together — `POST /vendor/register` or `POST /affiliate/register` — leaving the
 * application PENDING. The role is never sent to `/auth/register`.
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
 * Affiliate is offered only while the programme is open (`affiliate/programme.ts`).
 */
const ACCOUNT_TYPES = [
  { value: 'CUSTOMER', label: 'Customer', detail: 'Shop and track your orders.' },
  { value: 'B2B_BUYER', label: 'Business buyer', detail: 'Buy at wholesale terms and request quotes.' },
  { value: 'VENDOR', label: 'Vendor', detail: 'Sell to both retail and business buyers.' },
  ...(AFFILIATE_PROGRAMME_OPEN
    ? [{ value: 'AFFILIATE', label: 'Affiliate', detail: 'Promote listings and earn commission.' }]
    : []),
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

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    role: 'CUSTOMER',
    // Sent only when the account type is Vendor. The server validates both.
    businessName: '',
    sellerType: 'RETAILER',
    // Sent only when the account type is Affiliate.
    displayName: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /** The address already has an account: the way out is signing in, not this form. */
  const [emailTaken, setEmailTaken] = useState(false);
  /** The account exists and the seller or affiliate profile does not. */
  const [profileStepFailed, setProfileStepFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isVendor = form.role === 'VENDOR';
  const isAffiliate = form.role === 'AFFILIATE';
  const joinsAfterSignup = isVendor || isAffiliate;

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
    setError(null);
    setFieldErrors({});
    setEmailTaken(false);
    setProfileStepFailed(false);
    setSubmitting(true);

    let accountCreated = false;

    try {
      // Neither VENDOR nor AFFILIATE is ever sent to /auth/register — see the
      // header. Both are granted by the route that creates their profile.
      await signUp({
        firstName: form.firstName,
        lastName: form.lastName,
        email: form.email.trim(),
        password: form.password,
        role: joinsAfterSignup ? 'CUSTOMER' : form.role,
      });
      accountCreated = true;

      if (!joinsAfterSignup) {
        router.replace('/(tabs)');
        return;
      }

      if (isAffiliate) {
        // The referral code is issued server-side; only a display name is asked.
        await api.post(ENDPOINTS.affiliate.register, { displayName: form.displayName.trim() });
      } else {
        await api.post(VENDOR_REGISTER, {
          businessName: form.businessName.trim(),
          sellerType: form.sellerType,
        });
      }

      // The role was just granted, so the session's copy of the account is out
      // of date. Best effort: the workspace reads the server again regardless.
      await refreshProfile().catch(() => {});
      router.replace((isAffiliate ? '/affiliate' : '/vendor') as never);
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
        router.replace((isAffiliate ? '/affiliate' : '/vendor/onboarding') as never);
      }
      // Only this one status, and only from the server. Guessing from the
      // message would send somebody to sign in over what was a network error.
      setEmailTaken(!accountCreated && apiError.status === 409);
    } finally {
      setSubmitting(false);
    }
  };

  const complete =
    Boolean(form.firstName && form.lastName && form.email) &&
    form.password.length >= 8 &&
    (!isVendor || form.businessName.trim().length > 0) &&
    (!isAffiliate || form.displayName.trim().length >= 2);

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
                  title={isAffiliate ? 'Finish joining the programme' : 'Finish setting up selling'}
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  onPress={() =>
                    router.replace((isAffiliate ? '/affiliate' : '/vendor/onboarding') as never)
                  }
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
          autoComplete="given-name"
          editable={!profileStepFailed}
          testID="register-firstName"
        />
        <Input
          label="Last name"
          value={form.lastName}
          onChangeText={set('lastName')}
          error={fieldErrors.lastName}
          autoComplete="family-name"
          editable={!profileStepFailed}
          testID="register-lastName"
        />
        <Input
          label="Email"
          value={form.email}
          onChangeText={set('email')}
          error={fieldErrors.email}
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
          hint="At least 8 characters, including a letter and a number."
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          editable={!profileStepFailed}
          testID="register-password"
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

        {/* Only a display name is required; the rest is filled in on the affiliate profile. */}
        {isAffiliate ? (
          <Input
            label="Display name"
            value={form.displayName}
            onChangeText={set('displayName')}
            error={fieldErrors.displayName}
            hint="How you are identified in the programme."
            testID="register-displayName"
          />
        ) : null}

        {/* The only two fields `registerSellerSchema` requires. The rest is onboarding's. */}
        {isVendor ? (
          <>
            <Input
              label="Business name"
              value={form.businessName}
              onChangeText={set('businessName')}
              error={fieldErrors.businessName}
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
