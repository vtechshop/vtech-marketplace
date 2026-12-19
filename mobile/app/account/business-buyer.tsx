import React, { useEffect, useState } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { ApiError } from '../../src/api/client';
import { SellerImagePicker } from '../../src/components/vendor/SellerImagePicker';
import { B2B_PERMISSIONS, hasPermission } from '../../src/features/b2b/display';
import { buyerStatusLabel, buyerStatusTone } from '../../src/features/b2b/businessBuyerDisplay';
import {
  type BuyerApplication,
  type BuyerApplicationInput,
  useBuyerDocumentLink,
  useDeleteBuyerDocument,
  useMyBuyerApplication,
  useStartBuyerApplication,
  useSubmitBuyerApplication,
  useUpdateBuyerApplication,
  useUploadBuyerDocument,
} from '../../src/features/b2b/useBusinessBuyerApplication';
import {
  checkAddressLine,
  checkBusinessName,
  checkCity,
  checkGstin,
  checkGstinMatchesPan,
  checkPan,
  checkPersonName,
  checkPincode,
  checkState,
} from '../../src/lib/fieldRules';
import { validateForm } from '../../src/lib/validateForm';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ErrorState,
  Input,
  KeyboardScreen,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * Phase 3 — "Apply for business buying" on the account the person already
 * has (website: /account/business-buyer, same API).
 *
 * They stay a customer throughout. Wholesale buying opens when an
 * administrator approves; every rule is the server's, and the checks here are
 * the shared field rules, run so a slip is caught early.
 */

const EDITABLE = ['DRAFT', 'CHANGES_REQUESTED'];

type Form = {
  legalName: string;
  gstin: string;
  pan: string;
  contactPerson: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  pincode: string;
};

const EMPTY: Form = { legalName: '', gstin: '', pan: '', contactPerson: '', line1: '', line2: '', city: '', state: '', pincode: '' };

function formFrom(application: BuyerApplication | null): Form {
  if (!application) return EMPTY;
  return {
    legalName: application.legalName ?? '',
    gstin: application.gstin ?? '',
    pan: application.pan ?? '',
    contactPerson: application.contactPerson ?? '',
    line1: application.address?.line1 ?? '',
    line2: application.address?.line2 ?? '',
    city: application.address?.city ?? '',
    state: application.address?.state ?? '',
    pincode: application.address?.pincode ?? '',
  };
}

function checkDetails(form: Form) {
  const gstin = checkGstin(form.gstin);
  const pan = checkPan(form.pan);
  return validateForm({
    legalName: checkBusinessName(form.legalName, { label: 'Legal business name' }),
    gstin: gstin.error ? gstin : { value: gstin.value, error: checkGstinMatchesPan(gstin.value, pan.value) },
    pan,
    contactPerson: checkPersonName(form.contactPerson, { label: 'Contact person', required: false }),
    line1: checkAddressLine(form.line1, { label: 'Address line 1' }),
    line2: checkAddressLine(form.line2, { label: 'Address line 2', required: false, min: 1 }),
    city: checkCity(form.city),
    state: checkState(form.state),
    pincode: checkPincode(form.pincode),
  });
}

function toPayload(values: Record<string, any>): BuyerApplicationInput {
  return {
    legalName: values.legalName,
    gstin: values.gstin,
    pan: values.pan,
    contactPerson: values.contactPerson || null,
    address: {
      line1: values.line1,
      line2: values.line2 || null,
      city: values.city,
      state: values.state,
      pincode: values.pincode,
    },
  };
}

/** Server field errors (`body.address.city`) onto this form's keys (`city`). */
function serverErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const out: Record<string, string> = {};
  for (const entry of error.fieldErrors) {
    out[entry.field.replace(/^body\./, '').replace(/^address\./, '')] = entry.message;
  }
  return out;
}

export default function BusinessBuyerScreen() {
  const router = useRouter();
  const { user, refreshProfile } = useAuth();
  const mine = useMyBuyerApplication();
  const start = useStartBuyerApplication();
  const update = useUpdateBuyerApplication();
  const submit = useSubmitBuyerApplication();
  const upload = useUploadBuyerDocument();
  const remove = useDeleteBuyerDocument();
  const link = useBuyerDocumentLink();

  const application = mine.data?.application ?? null;
  const documents = mine.data?.documents ?? [];
  const requirements = mine.data?.requirements;
  const status = application?.status ?? null;
  const editable = status ? EDITABLE.includes(status) : false;
  const closed = status === 'REJECTED' || status === 'REVOKED';
  const canStartNew = mine.data?.canStartNew ?? false;
  const showForm = !application || editable || (closed && canStartNew);

  const [form, setForm] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [documentType, setDocumentType] = useState('PAN_CARD');
  const [masked, setMasked] = useState(false);

  // Load the saved details whenever the saved application changes
  // (adjusted during render rather than in an effect).
  const formKey = `${application?.id ?? 'none'}:${application?.updatedAt ?? ''}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  if (mine.data && loadedKey !== formKey) {
    setLoadedKey(formKey);
    setForm(formFrom(application));
  }

  // Approved on the server, but this session does not hold the permission yet.
  const approvedButStale = status === 'APPROVED' && !hasPermission(user, B2B_PERMISSIONS.quoteRequest);
  useEffect(() => {
    if (approvedButStale) void refreshProfile().catch(() => undefined);
  }, [approvedButStale, refreshProfile]);

  if (mine.isPending) return <Loading label="Loading your application…" />;
  if (mine.isError) {
    return <ErrorState title="Could not load your application" message={mine.error.message} onRetry={() => void mine.refetch()} />;
  }

  const set = (key: keyof Form) => (text: string) => setForm((prev) => ({ ...prev, [key]: text }));

  const fail = (error: unknown) => {
    setNotice(null);
    setProblem(error instanceof Error ? error.message : 'Something went wrong');
    setErrors(serverErrors(error));
  };

  const saveDetails = async (quiet = false): Promise<boolean> => {
    const { errors: found, values, ok } = checkDetails(form);
    setErrors(found);
    if (!ok) return false;
    try {
      if (application && editable) await update.mutateAsync(toPayload(values));
      else await start.mutateAsync(toPayload(values));
      if (!quiet) setNotice('Saved.');
      setProblem(null);
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };

  const onSubmit = async () => {
    if (!(await saveDetails(true))) return;
    try {
      await submit.mutateAsync();
      setNotice('Submitted. We will let you know once it has been reviewed.');
      setProblem(null);
    } catch (error) {
      fail(error);
    }
  };

  const types = requirements ? [...requirements.requiredDocumentTypes, ...requirements.optionalDocumentTypes] : [];
  const isAadhaar = documentType === 'MASKED_AADHAAR';
  const missing = (requirements?.requiredDocumentTypes ?? []).filter(
    (type) => !documents.some((doc) => doc.type === type && doc.status !== 'NEEDS_CORRECTION'),
  );
  const busy = start.isPending || update.isPending || submit.isPending || upload.isPending || remove.isPending;

  return (
    <KeyboardScreen style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: 'Business buyer' }} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        testID="business-buyer-screen"
      >
        <PageHeader
          title="Business buyer"
          description="Apply to buy at wholesale terms on this account. You stay a customer while we review it."
        />

        {application ? (
          <Card style={{ gap: spacing.sm }}>
            <Row gap={spacing.sm}>
              <AppText variant="smallStrong">Status</AppText>
              <Badge label={buyerStatusLabel(application.status)} tone={buyerStatusTone(application.status)} testID="business-buyer-status" />
            </Row>
            {status === 'PENDING' ? (
              <Alert tone="info" title="Your application is being reviewed">
                You can keep shopping as usual. We will notify you once a decision is made.
              </Alert>
            ) : null}
            {status === 'APPROVED' ? (
              <Alert tone="success" title="You can buy wholesale">
                Open the wholesale marketplace from the shopping mode switch.
              </Alert>
            ) : null}
            {status === 'CHANGES_REQUESTED' ? (
              <Alert tone="warning" title="Please update your application">
                {application.decisionReason ?? ''}
              </Alert>
            ) : null}
            {closed ? (
              <Alert tone="danger" title={status === 'REJECTED' ? 'Application not approved' : 'Business buyer access withdrawn'}>
                {`${application.decisionReason ?? ''}${canStartNew ? ' You can submit a new application below.' : ' Please contact support for help.'}`}
              </Alert>
            ) : null}
            {application.isLegacy && status === 'DRAFT' ? (
              <Alert tone="info" title="Verification is now required">
                Business buyer accounts now need to be verified. Your past orders and messages are unchanged, and you
                can still pay for wholesale orders you had already placed.
              </Alert>
            ) : null}
          </Card>
        ) : null}

        {notice ? <Alert tone="success" title={notice} testID="business-buyer-notice" /> : null}
        {problem ? (
          <Alert tone="danger" title="Something needs attention" testID="business-buyer-problem">
            {problem}
          </Alert>
        ) : null}

        {showForm ? (
          <Card style={{ gap: spacing.sm }}>
            <AppText variant="bodyStrong">Business details</AppText>
            <Input label="Legal business name" value={form.legalName} onChangeText={set('legalName')} error={errors.legalName} testID="business-buyer-legal-name" />
            <Input label="GSTIN" value={form.gstin} onChangeText={set('gstin')} error={errors.gstin} autoCapitalize="characters" maxLength={15} testID="business-buyer-gstin" />
            <Input label="PAN" value={form.pan} onChangeText={set('pan')} error={errors.pan} autoCapitalize="characters" maxLength={10} testID="business-buyer-pan" />
            <Input label="Contact person (optional)" value={form.contactPerson} onChangeText={set('contactPerson')} error={errors.contactPerson} />
            <Input label="Address line 1" value={form.line1} onChangeText={set('line1')} error={errors.line1} testID="business-buyer-line1" />
            <Input label="Address line 2 (optional)" value={form.line2} onChangeText={set('line2')} error={errors.line2} />
            <Input label="City" value={form.city} onChangeText={set('city')} error={errors.city} testID="business-buyer-city" />
            <Input label="State" value={form.state} onChangeText={set('state')} error={errors.state} testID="business-buyer-state" />
            <Input label="PIN code" value={form.pincode} onChangeText={set('pincode')} error={errors.pincode} keyboardType="number-pad" maxLength={6} testID="business-buyer-pincode" />
            <Button title="Save details" variant="secondary" onPress={() => void saveDetails()} loading={start.isPending || update.isPending} disabled={busy} testID="business-buyer-save" />
          </Card>
        ) : null}

        {(editable || showForm) && requirements ? (
          <Card style={{ gap: spacing.sm }}>
            <AppText variant="bodyStrong">Documents</AppText>
            <AppText variant="caption" color={colors.muted}>
              PAN card and GST registration certificate are required. Other proofs are optional.
            </AppText>
            {editable
              ? documents.map((document) => (
                  <View key={document.id} style={{ gap: spacing.xs }}>
                    <Row gap={spacing.sm} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <View style={{ flex: 1 }}>
                        <AppText variant="smallStrong">{requirements.documentLabels[document.type] ?? document.type}</AppText>
                        {document.status === 'NEEDS_CORRECTION' ? (
                          <AppText variant="caption" color={colors.danger}>
                            {`Needs a new copy${document.reviewNote ? `: ${document.reviewNote}` : '.'}`}
                          </AppText>
                        ) : null}
                      </View>
                      <Button
                        title="View"
                        size="sm"
                        variant="secondary"
                        onPress={() => link.mutate(document.id, { onSuccess: ({ url }) => void Linking.openURL(url) })}
                      />
                      {document.status !== 'ACCEPTED' ? (
                        <Button title="Remove" size="sm" variant="ghost" disabled={busy} onPress={() => remove.mutate(document.id, { onError: fail })} />
                      ) : null}
                    </Row>
                  </View>
                ))
              : null}
            <Select
              label="Document type"
              value={documentType}
              options={types.map((type) => ({
                value: type,
                label: `${requirements.documentLabels[type] ?? type}${requirements.requiredDocumentTypes.includes(type) ? ' (required)' : ''}`,
              }))}
              onChange={(next) => {
                setDocumentType(next);
                setMasked(false);
              }}
              testID="business-buyer-document-type"
            />
            {isAadhaar ? (
              <Checkbox
                label="This copy is MASKED — only the last 4 digits of the Aadhaar number are visible"
                checked={masked}
                onChange={setMasked}
              />
            ) : null}
            <SellerImagePicker
              onPicked={async (file) => {
                if (!application || !editable) {
                  if (!(await saveDetails(true))) return;
                }
                upload.mutate(
                  { file, type: documentType, maskedConfirmed: isAadhaar && masked },
                  { onSuccess: () => setProblem(null), onError: fail },
                );
              }}
              loading={upload.isPending}
              disabled={busy || (isAadhaar && !masked)}
              libraryLabel="Choose a photo of the document"
              cameraLabel="Photograph the document"
              pdfLabel="Choose a PDF"
              testID="business-buyer-upload"
            />
            {missing.length ? (
              <AppText variant="caption" color={colors.muted}>
                {`Still needed: ${missing.map((type) => requirements.documentLabels[type] ?? type).join(', ')}`}
              </AppText>
            ) : null}
            <Button title="Submit for review" onPress={() => void onSubmit()} loading={submit.isPending} disabled={busy} testID="business-buyer-submit" />
          </Card>
        ) : null}

        <Button title="Back to your account" variant="ghost" onPress={() => router.back()} />
      </ScrollView>
    </KeyboardScreen>
  );
}
