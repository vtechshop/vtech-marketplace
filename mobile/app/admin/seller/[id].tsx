import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import * as Linking from 'expo-linking';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  AdminGate,
  AdminScroll,
  Field,
  FieldGrid,
  QueryError,
  errorMessage,
  fieldError,
  formatDate,
} from '../../../src/components/admin';
import { useReviewVerification, useVerification } from '../../../src/features/admin/core/useAdminCore';
import type { ReviewDecision, VerificationDocument } from '../../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../../src/features/admin/permissions';
import { useAdminSellerBilling } from '../../../src/features/vendor/useSellerBilling';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Loading,
  Row,
  colors,
  radius,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE SELLER APPLICATION — `AdminSellerReview.jsx` `ReviewPanel`
 * ==========================================================================
 *
 * DOCUMENT LINKS ARE SHORT-LIVED SIGNATURES, minted by the server for this one
 * read after the reviewer's permission was checked. They are opened as they
 * are — a picture is shown here, anything else is handed to the phone's own
 * viewer — and never stored. One that has expired is fixed by pulling to
 * refresh, which asks the server for new ones.
 *
 * APPROVING A SELLER LETS THEM LIST PRODUCTS. It publishes nothing: each
 * product is approved separately.
 *
 * THE DECISION IS THE SERVER'S TO ACCEPT. This screen sends the decision, the
 * note and — for "request changes" — the list of changes, exactly as the
 * website does. Whether the application can still be decided is checked there.
 */

const IMAGE_FORMATS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'];

const DECISIONS: Record<
  ReviewDecision,
  { title: string; message: string; confirmLabel: string; destructive: boolean }
> = {
  APPROVED: {
    title: 'Approve this seller?',
    message: 'They will be able to list products. Nothing is published by this: each product is approved separately.',
    confirmLabel: 'Approve seller',
    destructive: false,
  },
  CHANGES_REQUIRED: {
    title: 'Request changes?',
    message: 'The seller is sent your note and the list of changes, and can submit again.',
    confirmLabel: 'Request changes',
    destructive: false,
  },
  REJECTED: {
    title: 'Reject this application?',
    message: 'The seller is told the application was rejected, with your note shown to them verbatim.',
    confirmLabel: 'Reject',
    destructive: true,
  },
};

function DocumentRow({ document }: { document: VerificationDocument }) {
  const [failed, setFailed] = useState<string | null>(null);
  const isImage = IMAGE_FORMATS.includes(String(document.format ?? '').toLowerCase());

  const open = async () => {
    setFailed(null);
    try {
      await Linking.openURL(document.url);
    } catch {
      setFailed('This document could not be opened on this phone. Pull down to refresh the link and try again.');
    }
  };

  return (
    <View style={{ gap: spacing.sm }} testID={`admin-seller-document-${document.id}`}>
      <Row justify="space-between" align="flex-start" gap={spacing.md}>
        <View style={{ flex: 1 }}>
          <AppText variant="smallStrong">{document.type.replace(/_/g, ' ')}</AppText>
          {document.originalFilename ? (
            <AppText variant="caption" color={colors.muted}>
              {document.originalFilename}
            </AppText>
          ) : null}
        </View>
        <Button
          title="Open"
          variant="secondary"
          size="sm"
          fullWidth={false}
          onPress={open}
          accessibilityHint="Opens the document outside the app"
          testID={`admin-seller-document-${document.id}-open`}
        />
      </Row>

      {isImage ? (
        <Pressable
          onPress={open}
          accessibilityRole="imagebutton"
          accessibilityLabel={`${document.type.replace(/_/g, ' ')}, open full size`}
          style={styles.preview}
        >
          <Image
            source={{ uri: document.url }}
            style={{ width: '100%', height: '100%' }}
            contentFit="contain"
            transition={150}
            // A signed link is a credential with minutes to live. Not kept.
            cachePolicy="none"
            accessibilityIgnoresInvertColors
          />
        </Pressable>
      ) : null}

      {failed ? (
        <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
          {failed}
        </AppText>
      ) : null}
    </View>
  );
}

function Application({ verificationId }: { verificationId: string }) {
  const router = useRouter();
  const query = useVerification(verificationId);
  const review = useReviewVerification();

  const [reviewNote, setReviewNote] = useState('');
  const [changes, setChanges] = useState('');
  const [deciding, setDeciding] = useState<ReviewDecision | null>(null);

  if (query.isPending) return <Loading label="Loading application…" />;

  if (query.isError) {
    return (
      <QueryError
        title="Could not load the application"
        error={query.error}
        onRetry={() => query.refetch()}
        testID="admin-seller-error"
      />
    );
  }

  const { seller, documents, submittedSnapshot, submission } = query.data;

  const decide = (decision: ReviewDecision) =>
    review.mutate(
      {
        verificationId,
        decision,
        reviewNote: reviewNote.trim() || undefined,
        changesRequested:
          decision === 'CHANGES_REQUIRED'
            ? changes
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean)
            : undefined,
      },
      {
        onSuccess: () => router.back(),
        onSettled: () => setDeciding(null),
      },
    );

  const pending = deciding ? DECISIONS[deciding] : null;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-seller">
      {review.isError ? (
        <Alert tone="danger" testID="admin-seller-review-error">
          {errorMessage(review.error)}
        </Alert>
      ) : null}

      <Card style={{ gap: spacing.md }}>
        <View style={{ gap: spacing.xs }}>
          <AppText variant="heading" accessibilityRole="header" testID="admin-seller-name">
            {seller.businessName}
          </AppText>
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            {seller.sellerType ? (
              <AppText variant="small" color={colors.muted}>
                {seller.sellerType}
              </AppText>
            ) : null}
            <Badge label={`Round ${submission.round}`} />
            <AppText variant="caption" color={colors.muted}>
              {formatDate(submission.submittedAt)}
            </AppText>
          </Row>
        </View>
        <FieldGrid>
          <Field label="GSTIN" value={submittedSnapshot?.gstNumber || '—'} />
          <Field label="Registration" value={submittedSnapshot?.businessRegistrationNumber || '—'} />
          <Field label="Contact" value={seller.contactPerson || '—'} />
          <Field label="Phone" value={seller.businessPhone || '—'} />
          <Field
            label="Location"
            value={[seller.address?.city, seller.address?.state].filter(Boolean).join(', ') || '—'}
          />
          <Field label="Channels" value={(seller.sellingChannels ?? []).join(', ') || 'Not chosen'} />
        </FieldGrid>
      </Card>

      <SellerBillingPanel sellerId={seller.id} />

      <Card style={{ gap: spacing.md }} testID="admin-seller-documents">
        <View>
          <AppText variant="heading" accessibilityRole="header">
            Documents
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Links expire in a few minutes.
          </AppText>
        </View>
        {documents.length === 0 ? (
          <AppText variant="small" color={colors.muted}>
            No documents attached.
          </AppText>
        ) : (
          documents.map((document) => <DocumentRow key={document.id} document={document} />)
        )}
      </Card>

      <Card style={{ gap: spacing.sm }} testID="admin-seller-decision">
        <AppText variant="heading" accessibilityRole="header">
          Decision
        </AppText>
        <Input
          label="Note to the seller"
          value={reviewNote}
          onChangeText={setReviewNote}
          maxLength={2000}
          multiline
          hint="Shown to them verbatim. Required in practice for a rejection."
          error={fieldError(review.error, 'reviewNote')}
          testID="admin-seller-note"
        />
        <Input
          label="Changes required (one per line)"
          value={changes}
          onChangeText={setChanges}
          multiline
          error={fieldError(review.error, 'changesRequested')}
          testID="admin-seller-changes"
        />

        <Button
          title="Approve seller"
          onPress={() => setDeciding('APPROVED')}
          disabled={review.isPending}
          testID="admin-seller-approve"
        />
        <Button
          title="Request changes"
          variant="secondary"
          onPress={() => setDeciding('CHANGES_REQUIRED')}
          disabled={review.isPending}
          testID="admin-seller-request-changes"
        />
        <Button
          title="Reject"
          variant="danger"
          onPress={() => setDeciding('REJECTED')}
          disabled={review.isPending}
          testID="admin-seller-reject"
        />
      </Card>

      <ConfirmDialog
        open={Boolean(pending)}
        title={pending?.title ?? ''}
        message={pending?.message}
        confirmLabel={pending?.confirmLabel}
        destructive={pending?.destructive}
        loading={review.isPending}
        onCancel={() => setDeciding(null)}
        onConfirm={() => deciding && decide(deciding)}
        testID="admin-seller-confirm"
      />
    </AdminScroll>
  );
}

/**
 * The seller's Billing & Invoice Details, READ-ONLY — the website's panel on
 * the same review. Shown only with the permission the server checks for it;
 * nothing here can change them. PAN arrives masked, the signature only as a
 * link that expires in minutes.
 */
function SellerBillingPanel({ sellerId }: { sellerId: string }) {
  const allowed = useCan(PERMISSIONS.SELLER_READ_ANY);
  const query = useAdminSellerBilling(sellerId, allowed);
  if (!allowed) return null;

  const details = query.data?.billingDetails;
  const address = details?.address;
  return (
    <Card style={{ gap: spacing.md }} testID="admin-seller-billing">
      <View>
        <AppText variant="heading" accessibilityRole="header">
          Billing & invoice details
        </AppText>
        <AppText variant="small" color={colors.muted}>
          Read-only. What this seller&apos;s invoices print.
        </AppText>
      </View>
      {query.isPending ? <Loading /> : null}
      {query.isError ? (
        <QueryError title="Could not load the billing details" error={query.error} onRetry={() => query.refetch()} />
      ) : null}
      {query.data && !details ? (
        <AppText variant="small" color={colors.muted}>
          Not set up yet — invoices use the registration details.
        </AppText>
      ) : null}
      {query.data ? (
        <FieldGrid>
          {details ? (
            <>
              <Field label="Legal name" value={details.legalBusinessName || '—'} />
              <Field
                label="Billing address"
                value={
                  [address?.line1, address?.line2, [address?.city, address?.state].filter(Boolean).join(', '), address?.pincode]
                    .filter(Boolean)
                    .join(', ') || '—'
                }
              />
              <Field label="Invoice email" value={details.invoiceEmail || '—'} />
              <Field label="Invoice phone" value={details.invoicePhone || '—'} />
              <Field label="Authorised signatory" value={details.authorizedSignatoryName || '—'} />
              <Field label="Logo" value={details.logo ? 'Added' : 'None'} />
              <Field label="Signature" value={details.signature ? 'Added' : 'None'} testID="admin-seller-billing-signature" />
            </>
          ) : null}
          <Field label="GSTIN (registration)" value={query.data.registration.gstNumber || '—'} />
          <Field label="PAN (masked)" value={query.data.registration.panNumber || '—'} testID="admin-seller-billing-pan" />
        </FieldGrid>
      ) : null}
      {details?.signature?.previewUrl ? (
        <Button
          title="View the signature (link expires in minutes)"
          variant="secondary"
          size="sm"
          fullWidth={false}
          onPress={() => void Linking.openURL(details.signature!.previewUrl as string)}
          testID="admin-seller-billing-signature-view"
        />
      ) : null}
    </Card>
  );
}

export default function AdminSellerApplicationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <>
      <Stack.Screen options={{ title: 'Application' }} />
      <AdminGate permission={PERMISSIONS.SELLER_APPROVE}>
        <Application verificationId={String(id)} />
      </AdminGate>
    </>
  );
}

const styles = StyleSheet.create({
  preview: {
    height: 220,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSunken,
    overflow: 'hidden',
  },
});
