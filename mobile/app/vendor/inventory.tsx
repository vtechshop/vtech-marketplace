import React, { useState } from 'react';
import {
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SizedImage } from '../../src/components/SizedImage';
import { Stack, useRouter } from 'expo-router';
import { ApiError } from '../../src/api/client';
import { useAuth } from '../../src/auth/AuthProvider';
import { SELLER_PERMISSIONS, fieldErrorMap } from '../../src/features/vendor/sellerProfile';
import {
  useAdjustStock,
  useSellerInventory,
  useSellerInventoryDetail,
  useUpdateInventorySettings,
  type SellerInventoryRow,
} from '../../src/features/vendor/sellerInventory';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  radius,
  spacing,
  KeyboardScreen,
} from '../../src/ui';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  INVENTORY — `pages/vendor/VendorInventory.jsx`
 * ==========================================================================
 *
 * Three numbers per product, and the distinction between them matters more
 * than any of them alone:
 *
 *   On hand    physical units the seller holds
 *   Reserved   held against live orders — real money is waiting on these
 *   Available  what a new buyer can actually take
 *
 * AVAILABILITY IS READ, NEVER COMPUTED. `available` is on-hand minus live
 * reservations, and reservations change whenever anybody opens a payment
 * anywhere on the platform. A phone that subtracted a cached `reserved` from a
 * cached `onHand` would show stock that is already spoken for — an oversell
 * arrived at by arithmetic. All three figures come from the server, the queries
 * never serve a cached copy, and this screen only displays them.
 *
 * Quantities move only through "Adjust": add or remove a number, or set the
 * exact count. The server records each change and refuses to take on-hand below
 * what is reserved.
 */
export default function VendorInventory() {
  const router = useRouter();
  const { user } = useAuth();

  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [adjusting, setAdjusting] = useState<SellerInventoryRow | null>(null);

  const query = useSellerInventory({ lowStockOnly });
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.total;

  // Writing stock is its own permission on the server. Without it the button is not offered.
  const canAdjust = Boolean(user?.permissions?.includes(SELLER_PERMISSIONS.INVENTORY_MANAGE));

  if (adjusting) {
    return (
      <AdjustPanel
        // A different product is a different form, not the last one's numbers.
        key={adjusting.productId}
        productId={adjusting.productId}
        name={adjusting.product?.name ?? 'Adjust stock'}
        onDone={() => setAdjusting(null)}
      />
    );
  }

  // Of the rows on screen, as the website counts them.
  const lowCount = rows.filter((row) => row.isLowStock).length;
  const outCount = rows.filter((row) => row.isOutOfStock).length;

  const header = (
    <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
      <View>
        <AppText variant="title" accessibilityRole="header">
          Inventory
        </AppText>
        {total !== undefined ? (
          <AppText variant="small" color={colors.muted} testID="inventory-total">
            {total} {total === 1 ? 'product' : 'products'}
            {outCount > 0 ? ` · ${outCount} out of stock` : ''}
            {lowCount > 0 ? ` · ${lowCount} running low` : ''}
          </AppText>
        ) : null}
      </View>
      <Row>
        <Chip
          label={lowStockOnly ? 'Showing low stock' : 'Show low stock only'}
          selected={lowStockOnly}
          onPress={() => setLowStockOnly((current) => !current)}
          testID="inventory-low-stock-toggle"
        />
      </Row>
    </View>
  );

  const renderItem = ({ item }: { item: SellerInventoryRow }) => (
    <Card testID={`inventory-${item.productId}`}>
      <Row align="flex-start" gap={spacing.md}>
        {item.product?.image ? (
          <SizedImage
            uri={item.product.image}
            displayWidth={48}
            style={styles.thumb}
            contentFit="cover"
            transition={150}
            cachePolicy="memory-disk"
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={styles.thumb} />
        )}
        <View style={{ flex: 1, gap: spacing.xs }}>
          {/* `product` is an object — a name, a SKU — or null. Never text itself. */}
          <AppText variant="bodyStrong" numberOfLines={2}>
            {item.product?.name ?? 'Product'}
          </AppText>
          {item.product?.sku ? (
            <AppText variant="caption" color={colors.muted}>
              {item.product.sku}
            </AppText>
          ) : null}
          <Row style={{ flexWrap: 'wrap' }} gap={spacing.xs}>
            {/* The server's own verdicts, not comparisons made here. */}
            {!item.trackInventory ? <Badge label="Not tracked" /> : null}
            {item.isOutOfStock ? <Badge label="Out of stock" tone="danger" /> : null}
            {item.isLowStock && !item.isOutOfStock ? <Badge label="Low stock" tone="warning" /> : null}
          </Row>
        </View>
      </Row>

      <Row justify="space-between" style={{ marginTop: spacing.md }}>
        <Stat label="On hand" value={String(item.totals.onHand)} />
        <Stat
          label="Reserved"
          value={item.totals.reserved > 0 ? String(item.totals.reserved) : '—'}
          muted
        />
        {/* The server's figure — not onHand minus reserved worked out here. */}
        <Stat label="Available" value={String(item.totals.available)} emphasis />
      </Row>

      {canAdjust ? (
        <View style={{ marginTop: spacing.md }}>
          <Button
            title="Adjust"
            variant="secondary"
            size="sm"
            onPress={() => setAdjusting(item)}
            testID={`inventory-adjust-${item.productId}`}
          />
        </View>
      ) : null}
    </Card>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: 'Inventory' }} />

      <FlatList
        testID="inventory-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={rows}
        keyExtractor={(row) => row.id}
        renderItem={renderItem}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        initialNumToRender={10}
        windowSize={7}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(query);
        }}
        refreshing={query.isRefetching && !query.isFetchingNextPage}
        onRefresh={() => void query.refetch()}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={query} testID="inventory" />
            {header}
          </>
        }
        ListEmptyComponent={
          query.isPending ? (
            <Loading label="Loading inventory…" />
          ) : query.isError && !query.data ? (
            <ErrorState
              title="Could not load inventory"
              message={(query.error as ApiError).message}
              onRetry={(query.error as ApiError).isRetryable ? () => void query.refetch() : undefined}
              testID="inventory-error"
            />
          ) : (
            <EmptyState
              title={lowStockOnly ? 'Nothing is running low' : 'No products yet'}
              description={
                lowStockOnly
                  ? 'Every product is above its low-stock threshold.'
                  : 'Inventory appears here once you create a product.'
              }
              actionLabel={lowStockOnly ? undefined : 'Add a product'}
              onAction={lowStockOnly ? undefined : () => router.push('/vendor/product/new' as never)}
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={query} what="products" testID="inventory" />}
      />
    </View>
  );
}

/* ========================================================================== *
 * Adjust one product's stock — the website's dialog, as a screen
 * ========================================================================== */

const WHOLE_NUMBER = /^-?\d+$/;

function AdjustPanel({
  productId,
  name,
  onDone,
}: {
  productId: string;
  name: string;
  onDone: () => void;
}) {
  const detail = useSellerInventoryDetail(productId);
  const adjust = useAdjustStock();
  const settings = useUpdateInventorySettings();

  const [mode, setMode] = useState<'delta' | 'setTo'>('delta');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [threshold, setThreshold] = useState('');

  const frame = (children: React.ReactNode) => (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: 'Adjust stock' }} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header">
            {name}
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Reserved units belong to live orders and cannot be removed here.
          </AppText>
        </View>
        {children}
      </ScrollView>
    </KeyboardScreen>
  );

  if (detail.isPending) {
    return frame(<Loading label="Loading…" />);
  }

  const inventory = detail.data?.inventory;
  const holds = detail.data?.activeHolds ?? [];

  // A FAILED lookup is not a pending one: say what happened and offer the retry.
  if (detail.isError || !inventory) {
    const error = detail.error as ApiError | null;
    return frame(
      <>
        <Alert tone="danger" title="Could not load this product’s stock" testID="inventory-adjust-error">
          {error?.message ?? 'The server did not return an inventory record for this product.'}
        </Alert>
        <View style={{ gap: spacing.sm }}>
          <Button title="Try again" onPress={() => void detail.refetch()} loading={detail.isFetching} />
          <Button title="Close" variant="secondary" onPress={onDone} />
        </View>
      </>,
    );
  }

  const typed = value.trim();
  const amount = Number(typed);
  // The server takes whole units only, and an exact count cannot be below zero.
  const valueProblem =
    typed === ''
      ? undefined
      : !WHOLE_NUMBER.test(typed)
        ? 'Enter a whole number'
        : mode === 'setTo' && amount < 0
          ? 'The count cannot be below zero'
          : undefined;

  const adjustErrors = fieldErrorMap(adjust.error);
  const settingsErrors = fieldErrorMap(settings.error);

  const save = () => {
    if (typed === '' || valueProblem) return;
    const note = reason.trim() || undefined;

    adjust.mutate(
      mode === 'delta'
        ? { productId, delta: amount, reason: note }
        : { productId, setTo: amount, reason: note },
      { onSuccess: onDone },
    );
  };

  const thresholdTyped = threshold.trim();
  const thresholdProblem =
    thresholdTyped !== '' && !/^\d+$/.test(thresholdTyped) ? 'Enter a whole number, 0 or more' : undefined;

  return frame(
    <>
      <Card>
        <Row justify="space-between">
          <Stat label="On hand" value={String(inventory.totals?.onHand ?? 0)} />
          <Stat label="Reserved" value={String(inventory.totals?.reserved ?? 0)} />
          <Stat label="Available" value={String(inventory.totals?.available ?? 0)} emphasis />
        </Row>
      </Card>

      {holds.length > 0 ? (
        <Alert tone="info" testID="inventory-holds">
          {`${holds.length} live ${holds.length === 1 ? 'order is' : 'orders are'} holding stock right now. Those units are not available to new buyers.`}
        </Alert>
      ) : null}

      <Card>
        {adjust.isError ? (
          <View style={{ marginBottom: spacing.md }}>
            <Alert tone="danger" testID="inventory-adjust-refused">
              {(adjust.error as Error).message}
            </Alert>
          </View>
        ) : null}

        <Row style={{ marginBottom: spacing.md }}>
          <Chip
            label="Add / remove"
            selected={mode === 'delta'}
            onPress={() => setMode('delta')}
            testID="inventory-mode-delta"
          />
          <Chip
            label="Set exact count"
            selected={mode === 'setTo'}
            onPress={() => setMode('setTo')}
            testID="inventory-mode-set"
          />
        </Row>

        <Input
          label={mode === 'delta' ? 'Change by' : 'Set on-hand to'}
          value={value}
          onChangeText={setValue}
          // A removal is a negative number, and the plain number pad has no minus sign.
          keyboardType={
            mode === 'setTo' ? 'number-pad' : Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'numeric'
          }
          hint={mode === 'delta' ? 'Use a negative number to remove stock' : 'Cannot go below reserved'}
          error={valueProblem ?? adjustErrors.delta ?? adjustErrors.setTo}
          testID="inventory-adjust-value"
        />
        <Input
          label="Reason"
          value={reason}
          onChangeText={setReason}
          maxLength={300}
          hint="Recorded in the audit trail. Optional."
          error={adjustErrors.reason}
          testID="inventory-adjust-reason"
        />

        <View style={{ gap: spacing.sm }}>
          <Button
            title="Save stock"
            onPress={save}
            loading={adjust.isPending}
            disabled={typed === '' || Boolean(valueProblem)}
            testID="inventory-adjust-save"
          />
          <Button title="Cancel" variant="secondary" onPress={onDone} testID="inventory-adjust-cancel" />
        </View>

        <Divider />

        {/*
          "Saved" is said only when the server said so. The field is cleared on
          success so its placeholder shows the stored value; on a failure the
          stored value is untouched and what was typed stays.
        */}
        <Input
          label="Low-stock warning at"
          value={threshold}
          onChangeText={setThreshold}
          keyboardType="number-pad"
          maxLength={7}
          placeholder={String(inventory.lowStockThreshold ?? 0)}
          hint="0 turns the warning off"
          error={thresholdProblem ?? settingsErrors.lowStockThreshold}
          testID="inventory-threshold"
        />
        <Button
          title="Save"
          variant="secondary"
          onPress={() =>
            settings.mutate(
              { productId, patch: { lowStockThreshold: Number(thresholdTyped) || 0 } },
              { onSuccess: () => setThreshold('') },
            )
          }
          loading={settings.isPending}
          disabled={thresholdTyped === '' || Boolean(thresholdProblem)}
          testID="inventory-threshold-save"
        />

        {settings.isError ? (
          <View style={{ marginTop: spacing.md }}>
            <Alert tone="danger" title="The low-stock warning was not saved">
              {(settings.error as Error).message}
            </Alert>
          </View>
        ) : null}
        {settings.isSuccess ? (
          <AppText
            variant="caption"
            color={colors.success}
            style={{ marginTop: spacing.sm }}
            accessibilityLiveRegion="polite"
            testID="inventory-threshold-saved"
          >
            Low-stock warning saved.
          </AppText>
        ) : null}
      </Card>
    </>,
  );
}

function Stat({
  label,
  value,
  emphasis = false,
  muted = false,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
  muted?: boolean;
}) {
  return (
    <View style={{ alignItems: 'center', flex: 1 }}>
      <AppText variant="caption" color={colors.muted}>
        {label}
      </AppText>
      <AppText
        variant={emphasis ? 'heading' : 'bodyStrong'}
        color={muted ? colors.muted : colors.ink}
        style={{ fontVariant: ['tabular-nums'] }}
      >
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceSunken,
  },
});
