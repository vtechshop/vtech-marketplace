import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { AdminGate, AdminScroll, Pager, QueryError } from '../../src/components/admin-finance';
import { PayoutActions } from '../../src/components/admin-finance/PayoutActions';
import { ADMIN_PERMISSIONS, useCan } from '../../src/features/admin/finance/access';
import {
  PAYEE_FILTERS,
  PAYOUT_FILTERS,
  payoutLabel,
  payoutTone,
} from '../../src/features/admin/finance/display';
import {
  dateTime,
  fieldErrorsOf,
  isObjectId,
  messageOf,
  newIdempotencyKey,
} from '../../src/features/admin/finance/shared';
import {
  useAdminCreatePayout,
  useAdminPayouts,
  type AdminPayout,
} from '../../src/features/admin/finance/useSettlement';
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
  Sheet,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  PAYOUTS — `AdminPayouts` in `pages/admin/AdminSettlements.jsx`
 * ==========================================================================
 *
 * Money leaving the business. Amounts are computed from the payable balance —
 * nobody types one.
 *
 * WHAT AN OPERATOR CAN DO
 * -----------------------
 * Read everything (`payout:read:any`). With `payout:manage`: pay somebody on
 * their behalf, through the same claim and the same idempotency as a
 * self-service request; retry a payout that has not been sent or whose outcome
 * is unknown; cancel one that has not been sent.
 *
 * THERE IS NO "APPROVE", "REJECT" OR "MARK AS PAID" HERE BECAUSE THERE IS NONE
 * ON THE SERVER. A payout is paid when the provider says so.
 */

/**
 * Paying somebody on their behalf.
 *
 * Takes a payee and nothing else. There is deliberately no amount field: the
 * server claims whatever is payable and computes the total.
 *
 * ONE KEY FOR THE LIFE OF THE SHEET, so a second press — or a retry after a
 * response that never arrived — is the same payout, not another.
 */
function ManualPayoutSheet({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (result: { payout: AdminPayout; duplicate: boolean }) => void;
}) {
  const [payeeType, setPayeeType] = useState<'SELLER' | 'AFFILIATE'>('SELLER');
  const [payeeId, setPayeeId] = useState('');
  const [idempotencyKey] = useState(() => newIdempotencyKey('admin'));

  const create = useAdminCreatePayout();
  const valid = isObjectId(payeeId.trim());
  const errors = fieldErrorsOf(create.error);
  const idError = errors.sellerId ?? errors.affiliateId;

  return (
    <Sheet
      open
      onClose={create.isPending ? () => undefined : onClose}
      title="Pay a payee"
      testID="manual-payout-sheet"
      footer={
        <>
          <Button
            title="Send payout"
            variant="danger"
            disabled={!valid}
            loading={create.isPending}
            onPress={() =>
              create.mutate({ payeeType, payeeId: payeeId.trim(), idempotencyKey }, { onSuccess: onDone })
            }
            testID="manual-payout-submit"
          />
          <Button title="Cancel" variant="secondary" onPress={onClose} disabled={create.isPending} />
        </>
      }
    >
      <View style={{ gap: spacing.md }}>
        <Alert tone="warning">
          This sends the payee&apos;s entire payable balance to their verified bank account. The amount is computed by the server; it cannot be set here.
        </Alert>

        <View>
          <Select
            label="Payee type"
            value={payeeType}
            options={[
              { value: 'SELLER', label: 'Seller' },
              { value: 'AFFILIATE', label: 'Affiliate' },
            ]}
            onChange={(next) => setPayeeType(next === 'AFFILIATE' ? 'AFFILIATE' : 'SELLER')}
            testID="manual-payout-type"
          />
          <Input
            label={payeeType === 'SELLER' ? 'Seller id' : 'Affiliate id'}
            value={payeeId}
            onChangeText={setPayeeId}
            autoCapitalize="none"
            autoCorrect={false}
            error={idError}
            hint="Copy it from the balances list."
            editable={!create.isPending}
            testID="manual-payout-id"
          />
        </View>

        {create.isError && !idError ? (
          <Alert tone="danger" testID="manual-payout-error">
            {messageOf(create.error)}
          </Alert>
        ) : null}
      </View>
    </Sheet>
  );
}

function PayoutCard({ payout, canManage }: { payout: AdminPayout; canManage: boolean }) {
  const router = useRouter();

  return (
    <Card testID={`payout-${payout.id}`} style={{ gap: spacing.sm }}>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
          {formatMoney(payout.amount)}
        </AppText>
        <Badge label={payoutLabel(payout.status)} tone={payoutTone(payout.status)} testID={`payout-status-${payout.id}`} />
        <Badge label={payout.payeeType === 'SELLER' ? 'Seller' : 'Affiliate'} />
        {payout.initiatedByAdmin ? <Badge label="manual" tone="brand" /> : null}
      </Row>

      <AppText variant="caption" color={colors.muted}>
        {payout.payoutNumber} · {payout.lineCount} item{payout.lineCount === 1 ? '' : 's'} ·{' '}
        {dateTime(payout.requestedAt)}
      </AppText>
      <AppText variant="caption" color={colors.muted}>
        {payout.destination?.accountHolderName ?? '—'} ••••{payout.destination?.last4 ?? ''} · via{' '}
        {payout.provider ?? '—'}
        {payout.providerReference ? ` · ${payout.providerReference}` : ''}
      </AppText>
      {payout.failureReason ? (
        <AppText variant="caption" color={colors.danger}>
          {payout.failureReason}
        </AppText>
      ) : null}
      {payout.attempts > 1 ? (
        <AppText variant="caption" color={colors.muted}>
          {payout.attempts} attempts
        </AppText>
      ) : null}

      {canManage ? <PayoutActions payout={payout} /> : null}

      <Button
        title="View details"
        variant="ghost"
        size="sm"
        onPress={() => router.push(`/admin/payout/${payout.id}` as never)}
        testID={`payout-open-${payout.id}`}
      />
    </Card>
  );
}

function Payouts() {
  const canManage = useCan(ADMIN_PERMISSIONS.PAYOUT_MANAGE);

  const [status, setStatus] = useState('');
  const [payeeType, setPayeeType] = useState('');
  const [page, setPage] = useState(1);
  const [manual, setManual] = useState(false);
  const [created, setCreated] = useState<{ payout: AdminPayout; duplicate: boolean } | null>(null);

  const payouts = useAdminPayouts({
    page,
    limit: 20,
    ...(status && { status }),
    ...(payeeType && { payeeType }),
  });

  const items = payouts.data?.items ?? [];

  return (
    <>
      <AdminScroll refreshing={payouts.isRefetching} onRefresh={() => void payouts.refetch()} testID="admin-payouts">
        <PageHeader
          title="Payouts"
          description="Money leaving the business. Amounts are computed from the payable balance — nobody types one."
        />

        {canManage ? (
          <Button
            title="Pay a seller"
            onPress={() => {
              setCreated(null);
              setManual(true);
            }}
            testID="payouts-manual"
          />
        ) : null}

        {created ? (
          <Alert
            tone={created.duplicate ? 'info' : 'success'}
            title={created.duplicate ? 'This payout was already created' : 'Payout initiated'}
            testID="payouts-created"
          >
            {`${created.payout.payoutNumber} · ${formatMoney(created.payout.amount)} · ${payoutLabel(created.payout.status)}`}
          </Alert>
        ) : null}

        <View>
          <Select
            label="Status"
            value={status}
            options={PAYOUT_FILTERS}
            onChange={(next) => {
              setStatus(next);
              setPage(1);
            }}
            testID="payouts-status"
          />
          <Select
            label="Payee"
            value={payeeType}
            options={PAYEE_FILTERS}
            onChange={(next) => {
              setPayeeType(next);
              setPage(1);
            }}
            testID="payouts-payee"
          />
        </View>

        {payouts.isPending ? <Loading /> : null}

        {!payouts.isPending && payouts.isError ? (
          <QueryError
            title="Could not load the payouts"
            error={payouts.error}
            onRetry={() => void payouts.refetch()}
            testID="payouts-error"
          />
        ) : null}

        {!payouts.isPending && !payouts.isError && items.length === 0 ? (
          <EmptyState title="No payouts" description="Payouts appear here as they are requested." />
        ) : null}

        {!payouts.isPending && !payouts.isError
          ? items.map((payout) => <PayoutCard key={payout.id} payout={payout} canManage={canManage} />)
          : null}

        {!payouts.isPending && !payouts.isError ? (
          <Pager pagination={payouts.data?.pagination} onPage={setPage} testID="payouts-pager" />
        ) : null}

      </AdminScroll>

      {manual ? (
        <ManualPayoutSheet
          onClose={() => setManual(false)}
          onDone={(result) => {
            setCreated(result);
            setManual(false);
          }}
        />
      ) : null}
    </>
  );
}

export default function AdminPayoutsScreen() {
  return (
    <AdminGate title="Payouts" permission={ADMIN_PERMISSIONS.PAYOUT_READ_ANY}>
      <Payouts />
    </AdminGate>
  );
}
