import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import { SellerImagePicker } from '../../src/components/vendor/SellerImagePicker';
import { fieldErrorMap } from '../../src/features/vendor/sellerProfile';
import {
  LIMITS,
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkEmail,
  checkIndianPhone,
  checkPersonName,
  checkPincode,
  checkState,
} from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';
import {
  BILLING_IMAGE_RULES,
  BILLING_IMAGE_TYPES,
  useRemoveBillingImage,
  useReplaceBillingImage,
  useSaveBilling,
  useSellerBilling,
  type BillingImageKind,
  type SellerBilling,
} from '../../src/features/vendor/useSellerBilling';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Row,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  BILLING & INVOICE DETAILS — the website's /vendor/billing, on a phone
 * ==========================================================================
 *
 * What this seller's invoices print: legal name, billing address, invoice
 * email and phone, and optionally a logo and a signature. The same endpoints
 * as the website. GSTIN and PAN are shown read-only from the registration —
 * they change in the business details, never here.
 *
 * Invoices already issued keep the details they were issued with. The
 * signature is private: it is shown through a link that works for minutes.
 */

type Form = {
  legalBusinessName: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  invoiceEmail: string;
  invoicePhone: string;
  authorizedSignatoryName: string;
};

function initialForm(details: SellerBilling['billingDetails']): Form {
  return {
    legalBusinessName: details?.legalBusinessName ?? '',
    line1: details?.address?.line1 ?? '',
    line2: details?.address?.line2 ?? '',
    city: details?.address?.city ?? '',
    state: details?.address?.state ?? '',
    pincode: details?.address?.pincode ?? '',
    country: details?.address?.country ?? 'India',
    invoiceEmail: details?.invoiceEmail ?? '',
    invoicePhone: details?.invoicePhone ?? '',
    authorizedSignatoryName: details?.authorizedSignatoryName ?? '',
  };
}

export default function SellerBillingScreen() {
  const query = useSellerBilling();

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'Billing & invoice details' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />}
        testID="seller-billing"
      >
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            Billing &amp; invoice details
          </AppText>
          <AppText variant="small" color={colors.muted}>
            What your invoices print. Invoices already issued keep the details they were issued with.
          </AppText>
        </View>

        {query.isPending ? (
          <View style={{ gap: spacing.md }} accessibilityLabel="Loading billing details">
            <Skeleton height={110} rounded={radius.lg} />
            <Skeleton height={360} rounded={radius.lg} />
          </View>
        ) : null}

        {query.isError ? (
          <Alert tone="danger" title="Could not load your billing details" testID="billing-load-error">
            <AppText variant="small">{query.error.message}</AppText>
            <View style={{ marginTop: spacing.sm }}>
              <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void query.refetch()} />
            </View>
          </Alert>
        ) : null}

        {query.isSuccess ? (
          <Workspace billing={query.data} />
        ) : null}
      </ScrollView>
    </View>
  );
}

function Workspace({ billing }: { billing: SellerBilling }) {
  const [form, setForm] = useState<Form>(() => initialForm(billing.billingDetails));
  return (
    <>
      <Registration registration={billing.registration} />
      <DetailsForm form={form} setForm={setForm} complete={billing.complete} />
      <ImageSlot kind="logo" billing={billing} />
      <ImageSlot kind="signature" billing={billing} />
      <Preview form={form} billing={billing} />
    </>
  );
}

/* --------------------------------------------------------------- registration, read-only */

function Registration({ registration }: { registration: SellerBilling['registration'] }) {
  const router = useRouter();
  return (
    <Card style={{ gap: spacing.sm }} testID="billing-registration">
      <AppText variant="heading" accessibilityRole="header">
        From your registration
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Printed on your invoices as registered. To change them, edit your business details.
      </AppText>
      <ReadOnly label="Business name" value={registration.businessName} />
      <ReadOnly label="GSTIN" value={registration.gstNumber} testID="billing-gstin" />
      <ReadOnly label="PAN · not printed on invoices" value={registration.panNumber} testID="billing-pan" />
      <Button
        title="Edit business details"
        variant="secondary"
        size="sm"
        fullWidth={false}
        onPress={() => router.push('/vendor/onboarding' as never)}
        testID="billing-edit-registration"
      />
    </Card>
  );
}

function ReadOnly({ label, value, testID }: { label: string; value: string | null; testID?: string }) {
  return (
    <View>
      <AppText variant="caption" color={colors.muted}>
        {label}
      </AppText>
      <AppText variant="bodyStrong" testID={testID}>
        {value || 'Not on record'}
      </AppText>
    </View>
  );
}

/* --------------------------------------------------------------- the details */

function DetailsForm({ form, setForm, complete }: { form: Form; setForm: React.Dispatch<React.SetStateAction<Form>>; complete: boolean }) {
  const save = useSaveBilling();
  const [saved, setSaved] = useState(false);
  // Problems found before sending, with the server's own rules (src/lib/fieldRules.js).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const serverErrors = fieldErrorMap(save.error);
  const errors: Record<string, string | undefined> = { ...serverErrors, ...problems };

  const set = (name: keyof Form) => (value: string) => {
    setSaved(false);
    setProblems(({ [name]: _a, [`address.${name}`]: _b, ...rest }) => rest);
    setForm((current) => ({ ...current, [name]: value }));
  };

  const submit = async () => {
    if (save.isPending) return;
    setSaved(false);

    const country = form.country.trim() || 'India';
    const { errors: found, values } = validateForm({
      legalBusinessName: checkBusinessName(form.legalBusinessName, { label: 'Legal business name' }),
      'address.line1': checkAddressLine(form.line1, { label: 'Address line 1' }),
      'address.line2': checkAddressLine(form.line2, { label: 'Address line 2', min: 1, required: false }),
      'address.city': checkCity(form.city),
      'address.state': checkState(form.state),
      // A 6-digit PIN is an Indian rule; the server applies it to Indian addresses only.
      ...(/^india$/i.test(country) ? { 'address.pincode': checkPincode(form.pincode) } : {}),
      invoiceEmail: checkEmail(form.invoiceEmail, { label: 'Invoice email' }),
      invoicePhone: checkIndianPhone(form.invoicePhone, { label: 'Invoice phone' }),
      authorizedSignatoryName: checkPersonName(form.authorizedSignatoryName, {
        label: 'Authorised signatory',
        required: false,
      }),
    });
    setProblems(found);
    if (Object.keys(found).length > 0) return;

    try {
      await save.mutateAsync({
        legalBusinessName: values.legalBusinessName,
        address: {
          line1: values['address.line1'],
          line2: values['address.line2'] ?? '',
          city: values['address.city'],
          state: values['address.state'],
          pincode: values['address.pincode'] ?? form.pincode.trim(),
          country,
        },
        invoiceEmail: values.invoiceEmail,
        invoicePhone: values.invoicePhone,
        authorizedSignatoryName: values.authorizedSignatoryName ?? '',
      });
      setSaved(true);
    } catch {
      // Shown below, in the server's words.
    }
  };

  const generalError = save.isError && Object.keys(serverErrors).length === 0 ? save.error.message : null;

  return (
    <Card style={{ gap: spacing.md }} testID="billing-form">
      <Row justify="space-between" gap={spacing.sm}>
        <AppText variant="heading" accessibilityRole="header" style={{ flexShrink: 1 }}>
          Invoice details
        </AppText>
        <Badge label={complete ? 'Complete' : 'Not set up yet'} tone={complete ? 'success' : 'warning'} testID="billing-status" />
      </Row>
      <AppText variant="small" color={colors.muted}>
        All fields are required except the second address line and the signatory&apos;s name.
      </AppText>

      <Input
        label="Legal business name"
        value={form.legalBusinessName}
        onChangeText={set('legalBusinessName')}
        error={errors.legalBusinessName}
        hint="As registered — for example “Acme Tools Private Limited”."
        maxLength={LIMITS.businessName.max} testID="billing-legal-name"
      />
      <Input
        label="Billing address"
        value={form.line1}
        onChangeText={set('line1')}
        error={errors['address.line1'] ?? errors.address}
        maxLength={LIMITS.addressLine.max} testID="billing-line1"
      />
      <Input label="Address line 2 (optional)" value={form.line2} onChangeText={set('line2')} error={errors['address.line2']} maxLength={LIMITS.addressLine.max} testID="billing-line2" />
      <Input label="City" value={form.city} onChangeText={set('city')} error={errors['address.city']} maxLength={LIMITS.city.max} testID="billing-city" />
      <Input label="State" value={form.state} onChangeText={set('state')} error={errors['address.state']} maxLength={LIMITS.state.max} testID="billing-state" />
      <Input
        label="Pincode"
        value={form.pincode}
        onChangeText={set('pincode')}
        error={errors['address.pincode']}
        keyboardType="number-pad"
        maxLength={6} testID="billing-pincode"
      />
      <Input
        label="Invoice email"
        value={form.invoiceEmail}
        onChangeText={set('invoiceEmail')}
        error={errors.invoiceEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        maxLength={LIMITS.email.max} testID="billing-email"
      />
      <Input
        label="Invoice phone"
        value={form.invoicePhone}
        onChangeText={set('invoicePhone')}
        error={errors.invoicePhone}
        keyboardType="phone-pad"
        maxLength={LIMITS.phone.max} testID="billing-phone"
      />
      <Input
        label="Authorised signatory (optional)"
        value={form.authorizedSignatoryName}
        onChangeText={set('authorizedSignatoryName')}
        error={errors.authorizedSignatoryName}
        hint="The person who signs your invoices. Printed under the signature."
        maxLength={LIMITS.fullName.max} testID="billing-signatory"
      />

      {generalError ? (
        <Alert tone="danger" testID="billing-save-error">
          {generalError}
        </Alert>
      ) : null}
      {saved ? (
        <Alert tone="success" testID="billing-saved">
          Saved. Your next invoice will use these details.
        </Alert>
      ) : null}

      <Button title="Save invoice details" loading={save.isPending} onPress={() => void submit()} testID="billing-save" />
    </Card>
  );
}

/* --------------------------------------------------------------- logo and signature */

function ImageSlot({ kind, billing }: { kind: BillingImageKind; billing: SellerBilling }) {
  const rules = BILLING_IMAGE_RULES[kind];
  const replace = useReplaceBillingImage();
  const remove = useRemoveBillingImage();
  const [confirming, setConfirming] = useState(false);

  const details = billing.billingDetails;
  const present = kind === 'logo' ? Boolean(details?.logo) : Boolean(details?.signature);
  const previewUrl = kind === 'logo' ? details?.logo?.url : details?.signature?.previewUrl;
  const failure = replace.error ?? remove.error;

  return (
    <Card style={{ gap: spacing.sm }} testID={`billing-${kind}`}>
      <Row justify="space-between" gap={spacing.sm}>
        <AppText variant="heading" accessibilityRole="header">
          {rules.label} (optional)
        </AppText>
        {present ? <Badge label="Added" tone="success" /> : null}
      </Row>
      <AppText variant="small" color={colors.muted}>
        {kind === 'logo'
          ? `Printed at the top of your invoices. PNG or JPEG, up to ${rules.limitLabel}.`
          : `Printed above your signatory's name. PNG or JPEG, up to ${rules.limitLabel}. Kept private — shown only to you here, and on your invoices.`}
      </AppText>

      <View style={styles.preview}>
        {present && previewUrl ? (
          <Image
            source={{ uri: previewUrl }}
            style={{ width: '100%', height: 96 }}
            contentFit="contain"
            accessibilityLabel={`${rules.label} preview`}
            testID={`billing-${kind}-preview`}
          />
        ) : (
          <AppText variant="small" color={colors.muted}>
            {present ? 'Preview unavailable right now' : `No ${rules.label.toLowerCase()} yet`}
          </AppText>
        )}
      </View>

      {failure ? (
        <Alert tone="danger" testID={`billing-${kind}-error`}>
          {failure.message}
        </Alert>
      ) : null}

      <SellerImagePicker
        onPicked={(file) => replace.mutate({ kind, file })}
        loading={replace.isPending}
        disabled={replace.isPending || remove.isPending}
        libraryLabel={present ? `Replace the ${rules.label.toLowerCase()}` : `Choose a ${rules.label.toLowerCase()}`}
        rules={{ accept: BILLING_IMAGE_TYPES, maxBytes: rules.maxBytes, acceptLabel: 'PNG or JPEG', limitLabel: rules.limitLabel }}
        testID={`billing-${kind}-picker`}
      />
      {present ? (
        <Button
          title={`Remove the ${rules.label.toLowerCase()}`}
          variant="ghost"
          size="sm"
          fullWidth={false}
          disabled={remove.isPending}
          onPress={() => setConfirming(true)}
          testID={`billing-${kind}-remove`}
        />
      ) : null}

      <ConfirmDialog
        open={confirming}
        title={`Remove the ${rules.label.toLowerCase()}?`}
        message="New invoices will be issued without it. Invoices already issued keep theirs."
        confirmLabel="Remove"
        destructive
        loading={remove.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => remove.mutate(kind, { onSettled: () => setConfirming(false) })}
        testID={`billing-${kind}-remove-dialog`}
      />
    </Card>
  );
}

/* --------------------------------------------------------------- how the invoice will read */

function Preview({ form, billing }: { form: Form; billing: SellerBilling }) {
  const { registration } = billing;
  const legal = form.legalBusinessName.trim();
  const name = legal || registration.businessName;
  const tradingAs = legal && legal.toLowerCase() !== registration.businessName.trim().toLowerCase();
  const cityLine = [form.city.trim(), form.state.trim()].filter(Boolean).join(', ');
  const lines = [form.line1, form.line2, [cityLine, form.pincode.trim()].filter(Boolean).join(' - '), form.country]
    .map((line) => line.trim())
    .filter(Boolean);
  const signatory = form.authorizedSignatoryName.trim();

  return (
    <Card style={{ gap: spacing.xs }} testID="billing-preview">
      <AppText variant="heading" accessibilityRole="header">
        How your invoice header will read
      </AppText>
      <View style={styles.paper}>
        <AppText variant="bodyStrong" testID="billing-preview-name">
          {name}
        </AppText>
        {tradingAs ? <AppText variant="small" color={colors.muted}>Trading as {registration.businessName}</AppText> : null}
        {lines.map((line) => (
          <AppText key={line} variant="small" color={colors.muted}>
            {line}
          </AppText>
        ))}
        {registration.gstNumber ? <AppText variant="smallStrong">GSTIN: {registration.gstNumber}</AppText> : null}
        {form.invoicePhone.trim() ? <AppText variant="small" color={colors.muted}>Phone: {form.invoicePhone.trim()}</AppText> : null}
        {form.invoiceEmail.trim() ? <AppText variant="small" color={colors.muted}>Email: {form.invoiceEmail.trim()}</AppText> : null}
        {signatory || billing.billingDetails?.signature ? (
          <View style={{ marginTop: spacing.md, alignItems: 'flex-end' }} testID="billing-preview-signatory">
            <AppText variant="smallStrong">For {name}</AppText>
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.lg }}>
              Authorised signatory
            </AppText>
            {signatory ? <AppText variant="smallStrong">{signatory}</AppText> : null}
          </View>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  preview: {
    height: 112,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.sm,
  },
  paper: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    padding: spacing.md,
    gap: 2,
  },
});
