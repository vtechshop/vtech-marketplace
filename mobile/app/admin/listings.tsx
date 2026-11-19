import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  errorMessage,
  fieldError,
  formatDate,
} from '../../src/components/admin';
import {
  useAdminListings,
  useReinstateListing,
  useSuspendListing,
} from '../../src/features/admin/core/useAdminCore';
import type { AdminListing } from '../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../src/features/admin/permissions';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { Alert, AppText, Badge, Button, Card, ConfirmDialog, Input, Row, Select, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  LISTINGS — `pages/admin/AdminListings.jsx`
 * ==========================================================================
 *
 * Every product on the platform, across sellers — and taking ONE down.
 * Suspending a listing removes it from the retail and wholesale storefronts and
 * from checkout, and tells its seller why; the seller's account is untouched.
 * Reinstating puts it back exactly as it was reviewed, only when the server
 * says it may go back.
 *
 * THE SCREEN MIRRORS THE SERVER'S RULES; IT DOES NOT ENFORCE THEM. Suspend and
 * Reinstate appear only with `product:suspend`, only on a listing the server
 * would act on, and Reinstate only when the server reports it eligible. The
 * server re-checks all of it, and a refusal is shown in its own words. The
 * same API, the same rules, as the website.
 */

const STATUS_FILTERS = [
  { value: '', label: 'Any status' },
  { value: 'PUBLISHED', label: 'Live' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'PENDING_REVIEW', label: 'Awaiting review' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ARCHIVED', label: 'Archived' },
];

const CHANNEL_FILTERS = [
  { value: '', label: 'Any channel' },
  { value: 'B2C', label: 'Retail' },
  { value: 'B2B', label: 'Wholesale' },
];

/** The server's own minimum: the reason is what the seller is told. */
const REASON_MIN = 10;
const REASON_MAX = 1000;

const STATUS_LABEL: Record<string, string> = { PUBLISHED: 'Live', PENDING_REVIEW: 'Awaiting review' };
const statusLabel = (status: string) =>
  STATUS_LABEL[status] ?? status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');

function statusTone(status: string): 'success' | 'danger' | 'warning' | 'neutral' {
  if (status === 'PUBLISHED') return 'success';
  if (status === 'SUSPENDED' || status === 'REJECTED') return 'danger';
  if (status === 'ARCHIVED') return 'neutral';
  return 'warning';
}

const channelLabel = (channel: string) => (channel === 'B2C' ? 'Retail' : 'Wholesale');

/** The reason is typed in the row itself; the confirmation names the listing and what will happen. */
function SuspendPanel({ listing, onClose, onDone }: { listing: AdminListing; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const suspend = useSuspendListing();
  const trimmed = reason.trim();
  const tooShort = trimmed.length < REASON_MIN;

  return (
    <View style={{ gap: spacing.sm }} testID="admin-listing-suspend">
      <Input
        label="Reason (the seller is told this)"
        placeholder="Why is this listing being taken down?"
        value={reason}
        onChangeText={setReason}
        maxLength={REASON_MAX}
        multiline
        autoFocus
        hint={tooShort ? `At least ${REASON_MIN} characters.` : `${trimmed.length} of ${REASON_MAX} characters.`}
        error={fieldError(suspend.error, 'reason')}
        testID="admin-listing-suspend-reason"
      />
      {suspend.isError && !fieldError(suspend.error, 'reason') ? (
        <Alert tone="danger" testID="admin-listing-suspend-error">
          {errorMessage(suspend.error)}
        </Alert>
      ) : null}
      <Row gap={spacing.sm}>
        <View style={{ flex: 1 }}>
          <Button title="Cancel" variant="secondary" size="sm" disabled={suspend.isPending} onPress={onClose} testID="admin-listing-suspend-cancel" />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title="Suspend listing"
            variant="danger"
            size="sm"
            disabled={tooShort}
            loading={suspend.isPending}
            onPress={() => setConfirming(true)}
            testID="admin-listing-suspend-submit"
          />
        </View>
      </Row>

      <ConfirmDialog
        open={confirming}
        title={`Suspend ${listing.name ?? 'this listing'}?`}
        message={`This takes the listing off both storefronts and out of checkout at once. ${listing.seller?.businessName ?? 'The seller'} can still sell everything else.`}
        confirmLabel="Suspend listing"
        destructive
        loading={suspend.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          suspend.mutate(
            { productId: listing.id, reason: trimmed },
            {
              onSuccess: () => {
                onDone(`${listing.name ?? 'The listing'} was suspended. Its seller has been told why.`);
                onClose();
              },
              onSettled: () => setConfirming(false),
            },
          )
        }
        testID="admin-listing-suspend-dialog"
      />
    </View>
  );
}

function ReinstatePanel({ listing, onClose, onDone }: { listing: AdminListing; onClose: () => void; onDone: (message: string) => void }) {
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const reinstate = useReinstateListing();

  return (
    <View style={{ gap: spacing.sm }} testID="admin-listing-reinstate">
      <Input
        label="Note (optional, kept with the record)"
        value={note}
        onChangeText={setNote}
        maxLength={REASON_MAX}
        testID="admin-listing-reinstate-note"
      />
      {reinstate.isError ? (
        <Alert tone="danger" testID="admin-listing-reinstate-error">
          {errorMessage(reinstate.error)}
        </Alert>
      ) : null}
      <Row gap={spacing.sm}>
        <View style={{ flex: 1 }}>
          <Button title="Cancel" variant="secondary" size="sm" disabled={reinstate.isPending} onPress={onClose} testID="admin-listing-reinstate-cancel" />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title="Reinstate listing"
            size="sm"
            loading={reinstate.isPending}
            onPress={() => setConfirming(true)}
            testID="admin-listing-reinstate-submit"
          />
        </View>
      </Row>

      <ConfirmDialog
        open={confirming}
        title={`Reinstate ${listing.name ?? 'this listing'}?`}
        message="The listing goes back on sale exactly as it was reviewed, and its seller is told."
        confirmLabel="Reinstate listing"
        loading={reinstate.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          reinstate.mutate(
            { productId: listing.id, note: note.trim() || undefined },
            {
              onSuccess: () => {
                onDone(`${listing.name ?? 'The listing'} is live again.`);
                onClose();
              },
              onSettled: () => setConfirming(false),
            },
          )
        }
        testID="admin-listing-reinstate-dialog"
      />
    </View>
  );
}

function Listings() {
  const canSuspend = useCan(PERMISSIONS.PRODUCT_SUSPEND);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [page, setPage] = useState(1);
  /** The listing an action is being written up for, and which one. */
  const [acting, setActing] = useState<{ id: string; kind: 'suspend' | 'reinstate' } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // One request per pause in typing, not one per letter.
  const term = useDebouncedValue(search.trim(), 350);

  const query = useAdminListings({
    page,
    limit: 20,
    ...(term && { q: term }),
    ...(status && { status }),
    ...(channel && { channel }),
  });

  const start = (id: string, kind: 'suspend' | 'reinstate') => {
    setDone(null);
    setActing({ id, kind });
  };

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-listings">
      <AdminIntro
        title="Listings"
        description="Every product on the platform, across sellers. Suspending one listing takes it off both storefronts and out of checkout, and tells its seller why — the seller's account is not affected."
      />

      {done ? (
        <Alert tone="success" title="Done" testID="admin-listings-done">
          {done}
        </Alert>
      ) : null}

      <View>
        <Input
          label="Search"
          placeholder="Name, SKU, brand or seller"
          value={search}
          onChangeText={(value) => {
            setSearch(value);
            setPage(1);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={100}
          returnKeyType="search"
          testID="admin-listings-search"
        />
        <Select
          label="Status"
          value={status}
          options={STATUS_FILTERS}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
          testID="admin-listings-status"
        />
        <Select
          label="Channel"
          value={channel}
          options={CHANNEL_FILTERS}
          onChange={(value) => {
            setChannel(value);
            setPage(1);
          }}
          testID="admin-listings-channel"
        />
      </View>

      <ListStatus
        query={query}
        label="listings"
        emptyTitle="No listings match"
        emptyDescription="Try a different search or filter."
        testID="admin-listings"
      />

      {query.data?.items.map((listing) => {
        const offerSuspend = canSuspend && listing.status === 'PUBLISHED';
        const offerReinstate = canSuspend && listing.status === 'SUSPENDED' && Boolean(listing.reinstatement?.eligible);
        const writing = acting?.id === listing.id ? acting.kind : null;

        return (
          <Card key={listing.id} style={{ gap: spacing.md }} testID={`admin-listing-${listing.id}`}>
            <View style={{ gap: spacing.xs }}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong">{listing.name}</AppText>
                <Badge
                  tone={statusTone(listing.status ?? '')}
                  label={statusLabel(listing.status ?? '')}
                  testID={`admin-listing-${listing.id}-status`}
                />
                {(listing.channels ?? []).map((entry) => (
                  <Badge key={entry} tone="neutral" label={channelLabel(entry)} />
                ))}
              </Row>
              <AppText variant="caption" color={colors.muted}>
                SKU {listing.sku}
                {listing.brand ? ` · ${listing.brand}` : ''}
              </AppText>
              <AppText variant="caption" color={colors.muted} testID={`admin-listing-${listing.id}-seller`}>
                Seller: {listing.seller?.businessName ?? listing.seller?.id ?? 'Unknown'}
                {listing.seller?.status && listing.seller.status !== 'APPROVED' ? ` (${listing.seller.status.toLowerCase()})` : ''}
              </AppText>

              {listing.status === 'SUSPENDED' && listing.suspension ? (
                <AppText variant="caption" color={colors.inkSoft} testID={`admin-listing-${listing.id}-reason`}>
                  Suspended{listing.suspension.at ? ` on ${formatDate(listing.suspension.at)}` : ''}:{' '}
                  {listing.suspension.reason ?? 'No reason recorded.'}
                </AppText>
              ) : null}
              {listing.status === 'SUSPENDED' && listing.reinstatement && !listing.reinstatement.eligible ? (
                <AppText variant="caption" color={colors.muted} testID={`admin-listing-${listing.id}-blocked`}>
                  Cannot be reinstated yet: {listing.reinstatement.problems.map((problem) => problem.message).join(' ')}
                </AppText>
              ) : null}
            </View>

            {writing === 'suspend' ? (
              <SuspendPanel listing={listing} onClose={() => setActing(null)} onDone={setDone} />
            ) : null}
            {writing === 'reinstate' ? (
              <ReinstatePanel listing={listing} onClose={() => setActing(null)} onDone={setDone} />
            ) : null}

            {!writing && (offerSuspend || offerReinstate) ? (
              <Row gap={spacing.sm}>
                {offerSuspend ? (
                  <View style={{ flex: 1 }}>
                    <Button
                      title="Suspend"
                      variant="danger"
                      size="sm"
                      onPress={() => start(listing.id, 'suspend')}
                      testID={`admin-listing-${listing.id}-suspend`}
                    />
                  </View>
                ) : null}
                {offerReinstate ? (
                  <View style={{ flex: 1 }}>
                    <Button
                      title="Reinstate"
                      variant="secondary"
                      size="sm"
                      onPress={() => start(listing.id, 'reinstate')}
                      testID={`admin-listing-${listing.id}-reinstate`}
                    />
                  </View>
                ) : null}
              </Row>
            ) : null}
          </Card>
        );
      })}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="listings" testID="admin-listings-pager" />
    </AdminScroll>
  );
}

export default function AdminListingsScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Listings' }} />
      <AdminGate permission={PERMISSIONS.PRODUCT_READ_ANY}>
        <Listings />
      </AdminGate>
    </>
  );
}
