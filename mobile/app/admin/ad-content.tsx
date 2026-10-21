import React, { useState } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import { AdminGate, AdminScroll, Field, FieldGrid, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { CONTENT_STATUS_FILTERS } from '../../src/features/admin/ads/display';
import {
  useApproveContent,
  useContentQueue,
  useRejectContent,
  type ContentBooking,
} from '../../src/features/admin/ads/useSpaces';
import { ADMIN_PERMISSIONS } from '../../src/features/admin/finance/access';
import { fieldErrorsOf, messageOf } from '../../src/features/admin/finance/shared';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  AD CREATIVE — `pages/admin/AdminSpaceContentReview.jsx`
 * ==========================================================================
 *
 * Moderating the creative a paid winner wants to run.
 *
 * WHAT APPROVING ACTUALLY DOES
 * ----------------------------
 * It takes a SNAPSHOT. `approvedContent` is what will serve, and it is written
 * only on approval, from the working copy at that instant — so a vendor cannot
 * get bland creative approved and then swap it. A revision goes back into this
 * queue while the approved version keeps running.
 *
 * Declining requires a reason, because the vendor has to know what to change.
 * The server requires one too; this form is not the enforcement.
 *
 * The queue holds PAID bookings only — the server adds that condition itself.
 */

function ReviewCard({ booking }: { booking: ContentBooking }) {
  const approve = useApproveContent();
  const reject = useRejectContent();

  const [reason, setReason] = useState('');

  const busy = approve.isPending || reject.isPending;
  const failure = approve.error ?? reject.error;
  const reasonError = fieldErrorsOf(reject.error).reason;
  const content = booking.content ?? {};
  const pending = booking.approvalStatus === 'SUBMITTED';

  return (
    <Card testID={`content-${booking.id}`} style={{ gap: spacing.md }}>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>
          {booking.space?.name ?? 'Placement'}
        </AppText>
        <Badge label={booking.period} />
        <Badge
          label={booking.approvalStatus}
          tone={booking.approvalStatus === 'APPROVED' ? 'success' : 'info'}
          testID={`content-status-${booking.id}`}
        />
      </Row>
      <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
        {formatMoney(booking.winningAmount)}
      </AppText>

      {/* The image is part of what is being approved, so it is shown, not just linked. */}
      {content.imageUrl ? (
        <Image
          source={{ uri: content.imageUrl }}
          style={{
            width: '100%',
            aspectRatio: 16 / 9,
            borderRadius: radius.md,
            backgroundColor: colors.surfaceMuted,
          }}
          contentFit="contain"
          accessibilityLabel="The image submitted for this placement"
          accessibilityIgnoresInvertColors
        />
      ) : null}

      <FieldGrid>
        <Field label="Headline" value={content.headline} />
        <Field label="Supporting line" value={content.subtext} />
        <Field label="Space" value={booking.space?.key} />
        <Field label="Link" value={content.ctaUrl} />
      </FieldGrid>
      <View style={{ gap: 2 }}>
        <AppText variant="caption" color={colors.muted}>
          Seller
        </AppText>
        <Mono>{booking.sellerId ?? '—'}</Mono>
      </View>
      <View style={{ gap: 2 }}>
        <AppText variant="caption" color={colors.muted}>
          Product
        </AppText>
        <Mono>{content.product ?? '—'}</Mono>
      </View>

      {booking.approvedContent ? (
        <AppText variant="caption" color={colors.muted}>
          Currently running: {booking.approvedContent.headline ?? 'no headline'} — it keeps running until this
          revision is approved.
        </AppText>
      ) : null}

      {booking.approvalStatus === 'REJECTED' && booking.rejectionReason ? (
        <AppText variant="caption" color={colors.muted}>
          {`Declined: ${booking.rejectionReason}`}
        </AppText>
      ) : null}

      {failure && !reasonError ? (
        <Alert tone="danger" testID={`content-failure-${booking.id}`}>
          {messageOf(failure)}
        </Alert>
      ) : null}

      {pending ? (
        <View>
          <Input
            label="Reason (required to decline)"
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            error={reasonError}
            hint="The seller sees this."
            testID={`content-reason-${booking.id}`}
          />
          <Row gap={spacing.sm}>
            <View style={{ flex: 1 }}>
              <Button
                title="Decline"
                variant="danger"
                disabled={busy || !reason.trim()}
                loading={reject.isPending}
                onPress={() => reject.mutate({ bookingId: booking.id, reason: reason.trim() })}
                testID={`content-decline-${booking.id}`}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                title="Approve"
                disabled={busy}
                loading={approve.isPending}
                onPress={() => approve.mutate({ bookingId: booking.id })}
                testID={`content-approve-${booking.id}`}
              />
            </View>
          </Row>
        </View>
      ) : null}
    </Card>
  );
}

function ContentQueue() {
  const [approvalStatus, setApprovalStatus] = useState('SUBMITTED');
  const [page, setPage] = useState(1);

  const queue = useContentQueue({ page, limit: 20, approvalStatus });
  const items = queue.data?.items ?? [];

  return (
    <AdminScroll refreshing={queue.isRefetching} onRefresh={() => void queue.refetch()} testID="admin-ad-content">
      <PageHeader
        title="Ad creative"
        description="What paid winners want to show in the placement they bought. Approving takes a snapshot — that snapshot is what runs, and a later edit does not change it until you approve again."
      />

      <Select
        label="Filter by status"
        value={approvalStatus}
        options={CONTENT_STATUS_FILTERS}
        onChange={(next) => {
          setApprovalStatus(next);
          setPage(1);
        }}
        testID="content-status"
      />

      {queue.isPending ? <Loading /> : null}

      {/* Guarded before anything reads `data`: a failure is not an empty queue. */}
      {!queue.isPending && queue.isError ? (
        <QueryError
          title="Could not load the queue"
          error={queue.error}
          onRetry={() => void queue.refetch()}
          testID="content-error"
        />
      ) : null}

      {!queue.isPending && !queue.isError && items.length === 0 ? (
        <EmptyState
          title="Nothing to review"
          description="Creative appears here once a winner has paid and submitted it."
        />
      ) : null}

      {!queue.isPending && !queue.isError
        ? items.map((booking) => <ReviewCard key={booking.id} booking={booking} />)
        : null}

      {!queue.isPending && !queue.isError ? (
        <Pager pagination={queue.data?.pagination} onPage={setPage} testID="content-pager" />
      ) : null}
    </AdminScroll>
  );
}

export default function AdminAdContentScreen() {
  return (
    <AdminGate title="Ad creative" permission={ADMIN_PERMISSIONS.SPONSORSHIP_MODERATE}>
      <ContentQueue />
    </AdminGate>
  );
}
