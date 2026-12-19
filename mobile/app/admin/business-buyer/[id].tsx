import React, { useState } from 'react';
import { Linking, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AdminGate, AdminScroll, Mono, QueryError } from '../../../src/components/admin-finance';
import { PERMISSIONS } from '../../../src/features/admin/permissions';
import { dateOnly } from '../../../src/features/admin/finance/shared';
import {
  type BuyerDecision,
  useAdminBusinessBuyer,
  useAdminBuyerDocumentLink,
  useReviewBusinessBuyer,
} from '../../../src/features/b2b/useBusinessBuyerApplication';
import { DOCUMENT_LABELS, buyerStatusLabel, buyerStatusTone } from '../../../src/features/b2b/businessBuyerDisplay';
import { Alert, AppText, Badge, Button, Card, Checkbox, Input, Loading, PageHeader, Row, colors, spacing } from '../../../src/ui';

/**
 * Phase 3 — one business buyer application (website: the panel beside the
 * list on /admin/business-buyers). Full PAN and GSTIN, the documents, the
 * history and the decision. The server logs this access and every document
 * link, requires a reason for everything but Approve, and refuses a
 * reviewer's own application.
 */

const DONE: Record<BuyerDecision, string> = {
  APPROVE: 'Business buyer approved',
  REQUEST_CHANGES: 'Changes requested from the applicant',
  REJECT: 'Application rejected',
  REVOKE: 'Business buyer access revoked',
  BLOCK_REAPPLY: 'New applications blocked for this account',
};

function Detail({ id }: { id: string }) {
  const detail = useAdminBusinessBuyer(id);
  const review = useReviewBusinessBuyer();
  const link = useAdminBuyerDocumentLink();
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [aadhaarChecked, setAadhaarChecked] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  if (detail.isPending) return <Loading label="Loading application…" />;
  if (detail.isError) {
    return <QueryError title="Could not load the application" error={detail.error} onRetry={() => void detail.refetch()} />;
  }

  const { application, applicant, documents, rounds, earlierApplications } = detail.data;
  const live = documents.filter((document) => !document.deleted);
  const hasAadhaar = live.some((document) => document.type === 'MASKED_AADHAAR');
  const pending = application.status === 'PENDING';
  const needsReason = !reason.trim();

  const decide = (decision: BuyerDecision) => {
    setDone(null);
    const documentNotes = Object.entries(notes)
      .filter(([, note]) => note.trim())
      .map(([documentId, note]) => ({ documentId, note: note.trim() }));
    review.mutate(
      {
        id,
        decision,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(decision === 'REQUEST_CHANGES' && documentNotes.length > 0 ? { documentNotes } : {}),
        ...(decision === 'APPROVE' && hasAadhaar ? { maskedAadhaarChecked: aadhaarChecked } : {}),
      },
      {
        onSuccess: () => {
          setDone(DONE[decision]);
          setReason('');
          setNotes({});
        },
      },
    );
  };

  const open = (documentId: string) =>
    link.mutate({ id, documentId }, { onSuccess: ({ url }) => void Linking.openURL(url) });

  const address = [
    application.address?.line1,
    application.address?.line2,
    application.address?.city,
    application.address?.state,
    application.address?.pincode,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <AdminScroll refreshing={detail.isRefetching} onRefresh={() => void detail.refetch()} testID="admin-business-buyer">
      <PageHeader
        title={application.legalName || 'Unnamed business'}
        description={applicant ? `${applicant.name} · ${applicant.email}` : undefined}
      />
      <Row gap={spacing.sm}>
        <Badge label={buyerStatusLabel(application.status)} tone={buyerStatusTone(application.status)} />
      </Row>

      {done ? <Alert tone="success" title={done} testID="business-buyer-done" /> : null}
      {review.isError ? <Alert tone="danger" title="Could not save the decision">{review.error.message}</Alert> : null}
      {link.isError ? <Alert tone="danger" title="Could not open the document">{link.error.message}</Alert> : null}
      {application.duplicateFlags?.length ? (
        <Alert tone="warning" title="Also used by another account">
          The same GSTIN or PAN appears on another account&apos;s application. Check before approving —
          approving it needs a note saying why it is legitimate.
        </Alert>
      ) : null}

      <Card style={{ gap: spacing.sm }}>
        <AppText variant="caption" color={colors.muted}>GSTIN</AppText>
        <Mono>{application.gstin ?? '—'}</Mono>
        <AppText variant="caption" color={colors.muted}>PAN</AppText>
        <Mono>{application.pan ?? '—'}</Mono>
        <AppText variant="caption" color={colors.muted}>Address</AppText>
        <AppText>{address || '—'}</AppText>
        <AppText variant="caption" color={colors.muted}>
          {`Submitted ${dateOnly(application.submittedAt)} · round ${application.round} · ${earlierApplications} earlier application(s)`}
        </AppText>
        {application.reapplyBlocked ? (
          <AppText variant="caption" color={colors.danger}>{`New applications blocked — ${application.reapplyBlockReason}`}</AppText>
        ) : null}
      </Card>

      <Card style={{ gap: spacing.sm }}>
        <AppText variant="bodyStrong">Documents</AppText>
        {live.length === 0 ? <AppText color={colors.muted}>No documents uploaded.</AppText> : null}
        {live.map((document) => (
          <View key={document.id} style={{ gap: spacing.xs }}>
            <Row gap={spacing.sm} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <AppText variant="smallStrong">{DOCUMENT_LABELS[document.type] ?? document.type}</AppText>
                <AppText variant="caption" color={colors.muted}>
                  {document.status.replace(/_/g, ' ').toLowerCase()}
                  {document.purged ? ' · file removed' : ''}
                </AppText>
              </View>
              {!document.purged ? (
                <Button title="Open" variant="secondary" size="sm" onPress={() => open(document.id)} testID={`business-buyer-open-${document.type}`} />
              ) : null}
            </Row>
            {pending ? (
              <Input
                label="Note if a new copy is needed (optional)"
                value={notes[document.id] ?? ''}
                onChangeText={(text) => setNotes((prev) => ({ ...prev, [document.id]: text }))}
                maxLength={1000}
              />
            ) : null}
          </View>
        ))}
      </Card>

      {rounds.length ? (
        <Card style={{ gap: spacing.xs }}>
          <AppText variant="bodyStrong">History</AppText>
          {rounds.map((round) => (
            <AppText key={round.round} variant="caption" color={colors.muted}>
              {`Round ${round.round}: submitted ${dateOnly(round.submittedAt)}${
                round.decision ? ` · ${round.decision.replace(/_/g, ' ').toLowerCase()} ${dateOnly(round.decidedAt)}` : ''
              }${round.reason ? ` — ${round.reason}` : ''}`}
            </AppText>
          ))}
        </Card>
      ) : null}

      <Card style={{ gap: spacing.sm }}>
        <Input
          label="Reason"
          value={reason}
          onChangeText={setReason}
          maxLength={1000}
          hint="Shown to the applicant. Required except to approve."
          testID="business-buyer-reason"
        />
        {pending && hasAadhaar ? (
          <Checkbox
            label="I checked the Aadhaar copy is masked (only the last 4 digits visible)"
            checked={aadhaarChecked}
            onChange={setAadhaarChecked}
          />
        ) : null}
        {pending ? (
          <>
            <Button
              title="Approve"
              onPress={() => decide('APPROVE')}
              loading={review.isPending && review.variables?.decision === 'APPROVE'}
              disabled={review.isPending || (hasAadhaar && !aadhaarChecked)}
              testID="business-buyer-approve"
            />
            <Button
              title="Request changes"
              variant="secondary"
              onPress={() => decide('REQUEST_CHANGES')}
              disabled={review.isPending || needsReason}
              testID="business-buyer-request-changes"
            />
          </>
        ) : null}
        {pending || application.status === 'CHANGES_REQUESTED' ? (
          <Button title="Reject" variant="secondary" onPress={() => decide('REJECT')} disabled={review.isPending || needsReason} testID="business-buyer-reject" />
        ) : null}
        {application.status === 'APPROVED' ? (
          <Button title="Revoke access" variant="secondary" onPress={() => decide('REVOKE')} disabled={review.isPending || needsReason} testID="business-buyer-revoke" />
        ) : null}
        {!application.reapplyBlocked ? (
          <Button title="Block new applications" variant="ghost" onPress={() => decide('BLOCK_REAPPLY')} disabled={review.isPending || needsReason} testID="business-buyer-block" />
        ) : null}
        {needsReason ? (
          <AppText variant="caption" color={colors.muted}>
            Enter a reason to request changes, reject, revoke or block.
          </AppText>
        ) : null}
      </Card>
    </AdminScroll>
  );
}

export default function AdminBusinessBuyerScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <AdminGate title="Business buyer" permission={PERMISSIONS.B2B_BUYER_VERIFY}>
      <Detail id={String(id ?? '')} />
    </AdminGate>
  );
}
