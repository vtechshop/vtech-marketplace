import React, { useState } from 'react';
import {
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { ApiError } from '../../src/api/client';
import {
  LIMITS,
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkEmail,
  checkGstin,
  checkIndianMobile,
  checkPersonName,
  checkPincode,
  checkState,
} from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';
import { SellerImagePicker } from '../../src/components/vendor/SellerImagePicker';
import {
  CHANNEL_LABEL,
  CHANNEL_OPTIONS,
  DEFAULT_SELLER_TYPE,
  DOCUMENT_TYPES,
  SELLER_STATUS_TONE,
  SELLER_TYPES,
  fieldErrorMap,
  sellerStatusLabel,
  statusText,
  useDeleteDocument,
  useDocumentLink,
  useMySeller,
  useRegisterSeller,
  useSetChannels,
  useSubmitVerification,
  useUploadDocument,
  type SellerDocument,
  type SellerProfile,
  type SellerVerification,
} from '../../src/features/vendor/sellerProfile';
import { useRegistrationOptions } from '../../src/features/affiliate/useAffiliate';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  Select,
  colors,
  radius,
  spacing,
  KeyboardScreen,
} from '../../src/ui';

/**
 * ==========================================================================
 *  SELL ON THE MARKETPLACE — `pages/vendor/VendorOnboarding.jsx`
 * ==========================================================================
 *
 * Registration through to verification, on one screen rather than four:
 * onboarding is one continuous task and the seller needs to see the whole of
 * it — what is done, what is outstanding, and exactly what a reviewer asked
 * them to fix.
 *
 * Open to ANY signed-in account, not only a vendor: this is the screen you
 * visit before you are one. `GET /vendor/me` says which half to draw.
 *
 * Every status renders honestly. A rejected seller sees the reviewer's note; a
 * seller asked for changes sees the itemised list and can resubmit from here; a
 * suspended account is readable but not editable, because the server refuses
 * every onboarding write while a suspension stands and a live control that can
 * only answer 403 is worse than none.
 *
 * DOCUMENTS ARE PRIVATE. The list carries no URL; "Open" asks the server for a
 * link that lasts five minutes and hands it to the phone's browser.
 */
export default function VendorOnboarding() {
  const query = useMySeller();

  if (query.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Sell on the marketplace' }} />
        <Loading label="Loading your seller account…" />
      </>
    );
  }

  if (query.isError) {
    const error = query.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Sell on the marketplace' }} />
        <ErrorState
          title="Could not load your seller account"
          message={error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
          testID="seller-account-error"
        />
      </>
    );
  }

  const { data } = query;

  if (!data.isSeller || !data.seller) return <RegisterForm />;

  return (
    <OnboardingStatus
      seller={data.seller}
      documents={data.documents ?? []}
      verifications={data.verifications ?? []}
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
    />
  );
}

/* ========================================================================== *
 * Apply to sell
 * ========================================================================== */

function RegisterForm() {
  const register = useRegisterSeller();
  /**
   * Admin → Settings → "Seller registration", as on the web. Only an explicit
   * `false` closes the form; the server refuses a closed registration anyway.
   */
  const registrationOptions = useRegistrationOptions();
  const registrationClosed = registrationOptions.data?.sellerRegistrationOpen === false;

  const [form, setForm] = useState({
    businessName: '',
    sellerType: DEFAULT_SELLER_TYPE,
    contactPerson: '',
    businessEmail: '',
    businessPhone: '',
    gstNumber: '',
    line1: '',
    city: '',
    state: '',
    pincode: '',
  });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => ({ ...current, [key]: '', [`address.${key}`]: '' }));
  };

  const submit = async () => {
    if (register.isPending || registrationClosed) return;
    setFormError(null);
    setFieldErrors({});

    /**
     * The server's rules (src/lib/fieldRules.js). Only the business name is
     * required now; anything else that was typed must be valid. Keys match the
     * server's field errors, `address.city` included.
     */
    const optional = { required: false };
    const { errors, values } = validateForm({
      businessName: checkBusinessName(form.businessName),
      contactPerson: checkPersonName(form.contactPerson, { label: 'Contact person', ...optional }),
      // A mobile, like the server (the seller checklist counts only a 10-digit mobile).
      businessPhone: checkIndianMobile(form.businessPhone, { label: 'Business phone', ...optional }),
      businessEmail: checkEmail(form.businessEmail, { label: 'Business email', ...optional }),
      gstNumber: checkGstin(form.gstNumber, optional),
      'address.line1': checkAddressLine(form.line1, { label: 'Address', ...optional }),
      'address.city': checkCity(form.city, optional),
      'address.state': checkState(form.state, optional),
      'address.pincode': checkPincode(form.pincode, optional),
    });
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    try {
      await register.mutateAsync({
        businessName: values.businessName,
        sellerType: form.sellerType,
        contactPerson: values.contactPerson ?? undefined,
        businessEmail: values.businessEmail ?? undefined,
        businessPhone: values.businessPhone ?? undefined,
        gstNumber: values.gstNumber ?? undefined,
        address: {
          line1: values['address.line1'] ?? '',
          city: values['address.city'] ?? '',
          state: values['address.state'] ?? '',
          pincode: values['address.pincode'] ?? '',
        },
      });
      // Nothing to navigate to: `/vendor/me` now answers with a seller, and
      // this screen redraws as the onboarding checklist.
    } catch (error) {
      setFieldErrors(fieldErrorMap(error));
      setFormError(error instanceof Error ? error.message : 'Your seller account could not be created.');
    }
  };

  return (
    <KeyboardScreen style={styles.page}>
      <Stack.Screen options={{ title: 'Sell on the marketplace' }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            Sell on the marketplace
          </AppText>
          <AppText variant="small" color={colors.muted}>
            One account sells both retail and wholesale. You keep the account you already have — this
            adds a seller profile to it, and nothing about your shopping changes.
          </AppText>
        </View>

        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Business details
          </AppText>
          <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.md }}>
            You can refine these later.
          </AppText>

          {registrationClosed ? (
            <View style={{ marginBottom: spacing.md }}>
              <Alert tone="warning" title="Seller registration is closed" testID="seller-register-closed">
                New seller registrations are closed at the moment. Please check back later.
              </Alert>
            </View>
          ) : null}

          {formError ? (
            <View style={{ marginBottom: spacing.md }}>
              <Alert tone="danger" testID="seller-register-error">
                {formError}
              </Alert>
            </View>
          ) : null}

          <Input
            label="Business name"
            value={form.businessName}
            onChangeText={set('businessName')}
            maxLength={LIMITS.businessName.max}
            textContentType="organizationName"
            error={fieldErrors.businessName || undefined}
            testID="seller-business-name"
          />
          <Select
            label="Seller type"
            value={form.sellerType}
            options={SELLER_TYPES}
            onChange={set('sellerType')}
            testID="seller-type"
          />
          {fieldErrors.sellerType ? (
            <AppText variant="caption" color={colors.danger} style={{ marginBottom: spacing.md }}>
              {fieldErrors.sellerType}
            </AppText>
          ) : null}
          <Input
            label="Contact person"
            value={form.contactPerson}
            onChangeText={set('contactPerson')}
            maxLength={LIMITS.fullName.max}
            textContentType="name"
            error={fieldErrors.contactPerson || undefined}
            testID="seller-contact-person"
          />
          <Input
            label="Business phone"
            value={form.businessPhone}
            onChangeText={set('businessPhone')}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            maxLength={LIMITS.phone.max}
            hint="10 digits, e.g. 9876543210"
            error={fieldErrors.businessPhone || undefined}
            testID="seller-business-phone"
          />
          <Input
            label="Business email"
            value={form.businessEmail}
            onChangeText={set('businessEmail')}
            keyboardType="email-address"
            textContentType="emailAddress"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={254}
            error={fieldErrors.businessEmail || undefined}
            testID="seller-business-email"
          />
          <Input
            label="GSTIN"
            value={form.gstNumber}
            onChangeText={set('gstNumber')}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={15}
            hint="15 characters. Optional now, required for verification."
            error={fieldErrors.gstNumber || undefined}
            testID="seller-gstin"
          />
          <Input
            label="Address"
            value={form.line1}
            onChangeText={set('line1')}
            maxLength={LIMITS.addressLine.max}
            textContentType="streetAddressLine1"
            error={fieldErrors['address.line1'] || undefined}
            testID="seller-address-line1"
          />
          <Input
            label="City"
            value={form.city}
            onChangeText={set('city')}
            maxLength={LIMITS.city.max}
            textContentType="addressCity"
            error={fieldErrors['address.city'] || undefined}
            testID="seller-address-city"
          />
          <Input
            label="State"
            value={form.state}
            onChangeText={set('state')}
            maxLength={LIMITS.state.max}
            textContentType="addressState"
            error={fieldErrors['address.state'] || undefined}
            testID="seller-address-state"
          />
          <Input
            label="PIN code"
            value={form.pincode}
            onChangeText={set('pincode')}
            keyboardType="number-pad"
            textContentType="postalCode"
            maxLength={6}
            error={fieldErrors['address.pincode'] || undefined}
            testID="seller-address-pincode"
          />

          <Button
            title="Create seller account"
            onPress={() => void submit()}
            loading={register.isPending}
            disabled={registrationClosed || form.businessName.trim() === ''}
            testID="seller-register-submit"
          />
        </Card>
      </ScrollView>
    </KeyboardScreen>
  );
}

/* ========================================================================== *
 * Where the application stands
 * ========================================================================== */

function OnboardingStatus({
  seller,
  documents,
  verifications,
  refreshing,
  onRefresh,
}: {
  seller: SellerProfile;
  documents: SellerDocument[];
  verifications: SellerVerification[];
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const router = useRouter();

  const setChannels = useSetChannels();
  const uploadDocument = useUploadDocument();
  const deleteDocument = useDeleteDocument();
  const submitVerification = useSubmitVerification();
  const documentLink = useDocumentLink();

  const [documentType, setDocumentType] = useState('GST_CERTIFICATE');
  const [removing, setRemoving] = useState<SellerDocument | null>(null);
  const [openProblem, setOpenProblem] = useState<string | null>(null);
  // The Seller Terms are accepted with each submission; the server records the version.
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  const latest = verifications[0];
  const canSubmit = ['PENDING', 'CHANGES_REQUIRED', 'REJECTED'].includes(seller.status);
  // A suspension is lifted by an administrator, not by the seller changing something here.
  const canEdit = seller.status !== 'SUSPENDED';
  const busy = setChannels.isPending || uploadDocument.isPending || submitVerification.isPending;
  const actionError = (setChannels.error ||
    uploadDocument.error ||
    submitVerification.error ||
    deleteDocument.error) as Error | null;

  const acceptedCount = documents.filter((document) => document.status === 'ACCEPTED').length;
  const typeLabel = SELLER_TYPES.find((type) => type.value === seller.sellerType)?.label;

  /** Mint a temporary link, then open it. Never stored, never shown. */
  const openDocument = async (documentId: string) => {
    setOpenProblem(null);
    try {
      const { url } = await documentLink.mutateAsync(documentId);
      await Linking.openURL(url);
    } catch (error) {
      setOpenProblem(
        error instanceof ApiError ? error.message : 'That document could not be opened on this phone.',
      );
    }
  };

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: seller.canSell ? 'Seller account' : 'Sell on the marketplace' }} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {/* Who this is, and where the account stands. */}
        <Card style={styles.hero} testID="seller-header">
          <AppText variant="overline" color={colors.accentSurface}>
            SELLER WORKSPACE
          </AppText>
          <AppText variant="title" color={colors.onPrimary} style={{ marginTop: spacing.xs }}>
            {seller.businessName}
          </AppText>
          <Row style={{ flexWrap: 'wrap', marginTop: spacing.sm }} gap={spacing.xs}>
            <Badge
              label={sellerStatusLabel(seller.status)}
              tone={SELLER_STATUS_TONE[seller.status] ?? 'neutral'}
              testID="seller-status"
            />
            {typeLabel ? <Badge label={typeLabel} /> : null}
            {seller.sellingChannels.map((channel) => (
              <Badge key={channel} label={CHANNEL_LABEL[channel] ?? channel} tone="brand" />
            ))}
          </Row>
          {seller.address?.city ? (
            <AppText variant="caption" color={colors.onPrimary} style={{ marginTop: spacing.sm, opacity: 0.8 }}>
              {seller.address.city}
              {seller.address.state ? `, ${seller.address.state}` : ''}
            </AppText>
          ) : null}
          {seller.canSell ? (
            <View style={{ marginTop: spacing.md }}>
              <Button
                title="Go to dashboard"
                variant="secondary"
                onPress={() => router.replace('/vendor' as never)}
                testID="seller-go-dashboard"
              />
            </View>
          ) : null}
          {/* Invoice details can be filled in in any status, as the business details can. */}
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Billing & invoice details"
              variant="ghost"
              onPress={() => router.push('/vendor/billing' as never)}
              testID="seller-go-billing"
            />
          </View>
        </Card>

        {actionError ? (
          <Alert tone="danger" testID="seller-action-error">
            {actionError.message}
          </Alert>
        ) : null}
        {openProblem ? <Alert tone="danger">{openProblem}</Alert> : null}

        {seller.status === 'UNDER_REVIEW' ? (
          <Alert tone="info" title="Your application is with our team" testID="seller-under-review">
            We will email you when a decision is made. You cannot list products until then.
          </Alert>
        ) : null}

        {seller.status === 'REJECTED' ? (
          <Alert tone="danger" title="Application not approved" testID="seller-rejected">
            <AppText variant="small" color={colors.inkSoft}>
              {seller.statusReason || 'Your application did not meet the requirements.'}
            </AppText>
            <AppText variant="caption" color={colors.inkSoft}>
              Correct the issue below and submit again.
            </AppText>
          </Alert>
        ) : null}

        {seller.status === 'CHANGES_REQUIRED' ? (
          <Alert
            tone="warning"
            title="Changes needed before we can approve you"
            testID="seller-changes-required"
          >
            {seller.statusReason ? (
              <AppText variant="small" color={colors.inkSoft}>
                {seller.statusReason}
              </AppText>
            ) : null}
            {(latest?.changesRequested ?? []).map((item) => (
              <AppText key={item} variant="small" color={colors.inkSoft}>
                • {item}
              </AppText>
            ))}
          </Alert>
        ) : null}

        {seller.status === 'SUSPENDED' ? (
          <Alert tone="danger" title="Account suspended" testID="seller-suspended">
            {seller.statusReason || 'Contact support for details.'}
          </Alert>
        ) : null}

        {/* Selling channels */}
        <Card testID="seller-channels">
          <AppText variant="heading" accessibilityRole="header">
            Selling channels
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            One account, both channels. You never need a second login.
          </AppText>
          <AppText variant="small" color={colors.inkSoft} style={{ marginVertical: spacing.md }}>
            Currently selling:{' '}
            <AppText variant="smallStrong">
              {seller.sellingChannels.length === 0
                ? 'Not chosen yet'
                : seller.sellingChannels.map((channel) => CHANNEL_LABEL[channel] ?? channel).join(' and ')}
            </AppText>
          </AppText>

          <View style={{ gap: spacing.sm }}>
            {CHANNEL_OPTIONS.map((option) => {
              const active =
                seller.sellingChannels.length === option.value.length &&
                option.value.every((channel) => seller.sellingChannels.includes(channel));
              const disabled = busy || !canEdit;

              return (
                <Pressable
                  key={option.label}
                  onPress={() => setChannels.mutate(option.value)}
                  disabled={disabled}
                  accessibilityRole="radio"
                  accessibilityLabel={`${option.label}. ${option.hint}`}
                  accessibilityState={{ selected: active, disabled }}
                  testID={`seller-channel-${option.value.join('-')}`}
                  style={[styles.choice, active && styles.choiceActive, disabled && { opacity: 0.6 }]}
                >
                  <View style={{ flex: 1 }}>
                    <AppText variant="smallStrong">{option.label}</AppText>
                    <AppText variant="caption" color={colors.muted}>
                      {option.hint}
                    </AppText>
                  </View>
                  <View style={[styles.radio, active && styles.radioActive]}>
                    {active ? <View style={styles.radioDot} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Card>

        {/* Verification documents */}
        <Card testID="seller-documents">
          <AppText variant="heading" accessibilityRole="header">
            Verification documents
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            Stored privately. Only you and our review team can open them.
          </AppText>

          <Row justify="space-between" style={styles.summary}>
            <View style={styles.summaryCell}>
              <AppText variant="overline" color={colors.muted}>
                STATUS
              </AppText>
              <Badge label={statusText(seller.status)} tone={SELLER_STATUS_TONE[seller.status] ?? 'neutral'} />
            </View>
            <View style={styles.summaryCell}>
              <AppText variant="overline" color={colors.muted}>
                UPLOADED
              </AppText>
              <AppText variant="bodyStrong" testID="seller-documents-uploaded">
                {documents.length}
              </AppText>
            </View>
            <View style={styles.summaryCell}>
              <AppText variant="overline" color={colors.muted}>
                ACCEPTED
              </AppText>
              <AppText variant="bodyStrong">{acceptedCount}</AppText>
            </View>
          </Row>

          {documents.length === 0 ? (
            <AppText variant="small" color={colors.muted}>
              No documents uploaded yet.
            </AppText>
          ) : (
            documents.map((document, index) => (
              <View key={document.id} testID={`seller-document-${document.id}`}>
                {index > 0 ? <Divider /> : null}
                <AppText variant="smallStrong">
                  {DOCUMENT_TYPES.find((type) => type.value === document.type)?.label ?? document.type}
                </AppText>
                <Row style={{ flexWrap: 'wrap', marginTop: spacing.xs }}>
                  <AppText variant="caption" color={colors.muted} style={{ flexShrink: 1 }}>
                    {document.originalFilename ?? 'Uploaded file'}
                  </AppText>
                  <Badge
                    label={document.status}
                    tone={
                      document.status === 'ACCEPTED'
                        ? 'success'
                        : document.status === 'REJECTED'
                          ? 'danger'
                          : 'neutral'
                    }
                  />
                </Row>
                {document.reviewNote ? (
                  <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
                    {document.reviewNote}
                  </AppText>
                ) : null}
                <Row style={{ marginTop: spacing.sm }}>
                  <View style={{ flex: 1 }}>
                    <Button
                      title="Open"
                      variant="secondary"
                      size="sm"
                      onPress={() => void openDocument(document.id)}
                      loading={documentLink.isPending && documentLink.variables === document.id}
                      testID={`seller-document-open-${document.id}`}
                    />
                  </View>
                  {document.status !== 'ACCEPTED' && canEdit ? (
                    <View style={{ flex: 1 }}>
                      <Button
                        title="Remove"
                        variant="ghost"
                        size="sm"
                        disabled={busy || deleteDocument.isPending}
                        onPress={() => setRemoving(document)}
                        testID={`seller-document-remove-${document.id}`}
                      />
                    </View>
                  ) : null}
                </Row>
              </View>
            ))
          )}

          {canEdit ? (
            <View style={styles.uploadBox}>
              <Select
                label="Document type"
                value={documentType}
                options={DOCUMENT_TYPES}
                onChange={setDocumentType}
                testID="seller-document-type"
              />
              <AppText variant="smallStrong" style={{ marginBottom: spacing.sm }}>
                File
              </AppText>
              <SellerImagePicker
                // Choosing the file is the decision; it is uploaded as the chosen type.
                onPicked={(file) => uploadDocument.mutate({ file, type: documentType })}
                loading={uploadDocument.isPending}
                disabled={busy}
                libraryLabel="Choose a photo of the document"
                cameraLabel="Photograph the document"
                pdfLabel="Choose a PDF"
                testID="seller-document-upload"
              />
              <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
                A PDF, or a clear photo or scan: JPEG, PNG, WebP, AVIF or GIF.
              </AppText>
            </View>
          ) : null}

          {canSubmit ? (
            <>
              <Divider />
              <AppText variant="smallStrong">Submit for verification</AppText>
              <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.md }}>
                {documents.length === 0
                  ? 'Upload at least one document first.'
                  : 'Our team reviews your documents and business details.'}
              </AppText>
              <Checkbox
                label="I have read and accept the Seller Terms, including the platform fee and how earnings are paid out."
                checked={acceptedTerms}
                onChange={setAcceptedTerms}
                testID="seller-accept-terms"
              />
              <Pressable
                onPress={() => router.push('/legal/seller-terms' as never)}
                accessibilityRole="link"
                hitSlop={8}
                testID="seller-read-terms"
                style={{ alignSelf: 'flex-start', paddingVertical: spacing.sm, marginBottom: spacing.sm }}
              >
                <AppText variant="smallStrong" color={colors.primary}>
                  Read the Seller Terms
                </AppText>
              </Pressable>
              <Button
                title={latest ? 'Resubmit for review' : 'Submit for review'}
                onPress={() => submitVerification.mutate()}
                loading={submitVerification.isPending}
                disabled={documents.length === 0 || busy || !acceptedTerms}
                testID="seller-submit-verification"
              />
            </>
          ) : null}
        </Card>

        {/* Review history */}
        {verifications.length > 0 ? (
          <Card testID="seller-review-history">
            <AppText variant="heading" accessibilityRole="header" style={{ marginBottom: spacing.sm }}>
              Review history
            </AppText>
            {verifications.map((entry, index) => (
              <View key={entry.id}>
                {index > 0 ? <Divider /> : null}
                <Row style={{ flexWrap: 'wrap' }}>
                  <AppText variant="smallStrong">Round {entry.round}</AppText>
                  <Badge label={entry.decision} tone={SELLER_STATUS_TONE[entry.decision] ?? 'neutral'} />
                  <AppText variant="caption" color={colors.muted}>
                    {new Date(entry.submittedAt).toLocaleDateString('en-IN')}
                  </AppText>
                </Row>
                {entry.reviewNote ? (
                  <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
                    {entry.reviewNote}
                  </AppText>
                ) : null}
              </View>
            ))}
          </Card>
        ) : null}
      </ScrollView>

      <ConfirmDialog
        open={removing !== null}
        title="Remove this document?"
        message={
          removing
            ? `“${removing.originalFilename ?? 'Uploaded file'}” is deleted. If it is still needed for verification you will have to upload it again.`
            : undefined
        }
        confirmLabel="Remove"
        destructive
        loading={deleteDocument.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          deleteDocument.mutate(removing.id, { onSettled: () => setRemoving(null) });
        }}
        testID="seller-document-remove-dialog"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl },
  hero: { backgroundColor: colors.primaryDeep, borderColor: colors.primaryDeep },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 56,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  choiceActive: { borderColor: colors.primary, backgroundColor: colors.brandSurface },
  radio: {
    width: 18,
    height: 18,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioActive: { borderColor: colors.primary, backgroundColor: colors.primary },
  radioDot: { width: 6, height: 6, borderRadius: radius.pill, backgroundColor: colors.onPrimary },
  summary: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    marginVertical: spacing.md,
  },
  summaryCell: { flex: 1, alignItems: 'center', gap: spacing.xs },
  uploadBox: {
    marginTop: spacing.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderStrong,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceMuted,
    padding: spacing.md,
  },
});
