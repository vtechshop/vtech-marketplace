import React from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useSellerBalance,
  useSellerProfile,
  useVendorOrders,
  useVendorRfqs,
} from '../../src/features/vendor/useVendor';
import { useAuth } from '../../src/auth/AuthProvider';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  SELLER DASHBOARD  (Phase P C2)
 * ==========================================================================
 *
 * What needs doing, and what is owed. Everything on this screen is a COUNT or
 * an AMOUNT the server computed — nothing is aggregated here.
 *
 * The balance is the sharpest example. It is derived from an immutable ledger
 * and reconciled by `recomputeBalance()`; a figure a phone added up from a
 * page of settlement rows would be a different number, shown to the person
 * whose income it is.
 */
export default function VendorDashboard() {
  const router = useRouter();
  const { user } = useAuth();

  const profile = useSellerProfile();
  const balance = useSellerBalance();
  // The default view of each queue — the one a seller opens first.
  const retail = useVendorOrders('B2C');
  const wholesale = useVendorOrders('B2B');
  const rfqs = useVendorRfqs();

  const isVendor = user?.roles?.includes('VENDOR');

  if (!isVendor) {
    return (
      <EmptyState
        title="You do not have a seller account"
        description="Selling is enabled from the web console, where verification documents can be uploaded."
      />
    );
  }

  if (profile.isPending) return <Loading label="Loading your console…" />;

  if (profile.isError) {
    const error = profile.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void profile.refetch() : undefined}
      />
    );
  }

  const seller = profile.data?.seller as Record<string, unknown> | undefined;
  const status = String(seller?.status ?? 'UNKNOWN');
  const money = balance.data?.balance;

  const retailCount = retail.data?.pages[0]?.items.length ?? 0;
  const wholesaleCount = wholesale.data?.pages[0]?.items.length ?? 0;
  const rfqCount = rfqs.data?.pages[0]?.items.length ?? 0;

  const refreshing =
    profile.isRefetching || balance.isRefetching || retail.isRefetching || rfqs.isRefetching;

  const tiles: { label: string; value: string; href: string; hint?: string }[] = [
    { label: 'Retail orders', value: String(retailCount), href: '/vendor/orders?channel=B2C' },
    { label: 'Wholesale orders', value: String(wholesaleCount), href: '/vendor/orders?channel=B2B' },
    { label: 'RFQs waiting', value: String(rfqCount), href: '/vendor/rfqs' },
  ];

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            void profile.refetch();
            void balance.refetch();
            void retail.refetch();
            void rfqs.refetch();
          }}
        />
      }
    >
      <Card>
        <Row justify="space-between">
          <AppText variant="title" numberOfLines={1} style={{ flex: 1 }}>
            {String(seller?.businessName ?? 'Your store')}
          </AppText>
          <Badge
            label={status.replace(/_/g, ' ')}
            tone={status === 'APPROVED' ? 'success' : status === 'SUSPENDED' ? 'danger' : 'warning'}
          />
        </Row>
        {status !== 'APPROVED' ? (
          <AppText variant="caption" color={colors.onMuted} style={{ marginTop: spacing.xs }}>
            {status === 'SUSPENDED'
              ? 'Your listings are not visible while the account is suspended.'
              : 'Your listings go live once verification is approved.'}
          </AppText>
        ) : null}
      </Card>

      {/* Money. Read-only, and never cached long — see useSellerBalance. */}
      <Card onPress={() => router.push('/vendor/settlements')} accessibilityLabel="Settlement">
        <AppText variant="heading">Settlement</AppText>
        <Divider />
        {balance.isPending ? (
          <Loading label="Loading your balance…" />
        ) : (
          <>
            <Row justify="space-between">
              <AppText variant="caption" color={colors.muted}>
                Payable now
              </AppText>
              <AppText variant="bodyStrong">{formatMoney(money?.payable)}</AppText>
            </Row>
            <Row justify="space-between">
              <AppText variant="caption" color={colors.muted}>
                On hold
              </AppText>
              <AppText variant="caption">{formatMoney(money?.held)}</AppText>
            </Row>
            <Row justify="space-between">
              <AppText variant="caption" color={colors.muted}>
                Being paid out
              </AppText>
              <AppText variant="caption">{formatMoney(money?.processing)}</AppText>
            </Row>
          </>
        )}
      </Card>

      <View style={{ gap: spacing.sm }}>
        <AppText variant="heading">Needs attention</AppText>
        {tiles.map((tile) => (
          <Card
            key={tile.label}
            onPress={() => router.push(tile.href as never)}
            accessibilityLabel={`${tile.label}, ${tile.value}`}
          >
            <Row justify="space-between">
              <AppText variant="bodyStrong">{tile.label}</AppText>
              <Badge label={tile.value} tone={Number(tile.value) > 0 ? 'info' : 'neutral'} />
            </Row>
          </Card>
        ))}
      </View>

      <View style={{ gap: spacing.sm }}>
        <AppText variant="heading">Manage</AppText>
        {[
          { label: 'Products', href: '/vendor/products', hint: 'Listings and lifecycle' },
          { label: 'Inventory', href: '/vendor/inventory', hint: 'Stock and availability' },
          { label: 'Campaigns', href: '/vendor/campaigns', hint: 'Sponsored placements' },
        ].map((entry) => (
          <Card
            key={entry.href}
            onPress={() => router.push(entry.href as never)}
            accessibilityLabel={entry.label}
          >
            <AppText variant="bodyStrong">{entry.label}</AppText>
            <AppText variant="caption" color={colors.muted}>
              {entry.hint}
            </AppText>
          </Card>
        ))}
      </View>
    </ScrollView>
  );
}
