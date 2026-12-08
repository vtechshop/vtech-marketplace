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
} from '../../src/components/admin';
import { useAdminAdjustStock, useAdminInventory } from '../../src/features/admin/core/useAdminCore';
import type { AdminInventoryEntry } from '../../src/features/admin/core/types';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Input,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  INVENTORY — `pages/admin/AdminOperations.jsx` `AdminInventory`
 * ==========================================================================
 *
 * Stock across every seller, and the console's one operational write: a
 * correction.
 *
 * A CORRECTION RUNS THE SAME CHECKS A SELLER'S OWN ADJUSTMENT DOES — on the
 * server. It cannot push on-hand below what live orders have reserved, and
 * this screen does not try to work out whether it would: it sends the figure
 * and shows the answer.
 *
 * THE OWNING SELLER IS NEVER SENT. The server reads it from the inventory
 * record; a seller id from here would be a value the API is right to ignore.
 *
 * "Add or remove" and "set to" are different intentions and the server takes
 * one or the other, never both. A reason is required: a platform correction to
 * somebody else's books needs an explanation.
 */

type Mode = 'delta' | 'setTo';

const MODES = [
  { value: 'delta', label: 'Add or remove units' },
  { value: 'setTo', label: 'Set on-hand to an exact figure' },
];

/** The correction, written up in the row it applies to. */
function CorrectionPanel({ entry, onClose }: { entry: AdminInventoryEntry; onClose: () => void }) {
  const adjust = useAdminAdjustStock();

  const [mode, setMode] = useState<Mode>('delta');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);

  // A whole number and nothing else. "5 boxes" is not a quantity.
  const typed = value.trim();
  const valid = mode === 'delta' ? /^-?\d+$/.test(typed) : /^\d+$/.test(typed);
  const quantity = valid ? Number.parseInt(typed, 10) : null;
  const ready = quantity !== null && reason.trim().length > 0;

  const productId = entry.product?.id ?? entry.productId;
  const name = entry.product?.name ?? 'this product';

  const submit = () => {
    if (quantity === null) return;
    adjust.mutate(
      mode === 'delta'
        ? { productId, delta: quantity, reason: reason.trim() }
        : { productId, setTo: quantity, reason: reason.trim() },
      { onSuccess: onClose, onSettled: () => setConfirming(false) },
    );
  };

  const quantityError = fieldError(adjust.error, 'delta', 'setTo');
  const reasonError = fieldError(adjust.error, 'reason');

  return (
    <View testID="admin-inventory-correct">
      <AppText variant="heading" accessibilityRole="header" style={{ marginBottom: spacing.xs }}>
        Correct stock
      </AppText>
      <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.md }}>
        This is recorded against the seller who owns the product, with your name on it.
      </AppText>

      <Select
        label="Change"
        value={mode}
        options={MODES}
        onChange={(next) => {
          setMode(next as Mode);
          setValue('');
        }}
        testID="admin-inventory-correct-mode"
      />
      <Input
        label={mode === 'delta' ? 'Units (negative to remove)' : 'New on-hand quantity'}
        value={value}
        onChangeText={setValue}
        keyboardType={mode === 'delta' ? 'numbers-and-punctuation' : 'number-pad'}
        error={quantityError ?? (typed && !valid ? 'Enter a whole number.' : undefined)}
        testID="admin-inventory-correct-value"
      />
      <Input
        label="Reason"
        value={reason}
        onChangeText={setReason}
        maxLength={300}
        placeholder="Stock count, damage write-off, delivery received…"
        hint="Required. A platform correction to somebody else's books needs an explanation."
        error={reasonError}
        testID="admin-inventory-correct-reason"
      />

      {adjust.isError && !quantityError && !reasonError ? (
        <View style={{ marginBottom: spacing.md }}>
          <Alert tone="danger" testID="admin-inventory-correct-error">
            {errorMessage(adjust.error)}
          </Alert>
        </View>
      ) : null}

      <Row gap={spacing.sm}>
        <View style={{ flex: 1 }}>
          <Button
            title="Cancel"
            variant="secondary"
            size="sm"
            disabled={adjust.isPending}
            onPress={onClose}
            testID="admin-inventory-correct-cancel"
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title="Apply correction"
            size="sm"
            disabled={!ready}
            loading={adjust.isPending}
            onPress={() => setConfirming(true)}
            testID="admin-inventory-correct-apply"
          />
        </View>
      </Row>

      <ConfirmDialog
        open={confirming}
        title="Apply this correction?"
        message={
          quantity === null
            ? undefined
            : mode === 'delta'
              ? `${quantity >= 0 ? `Add ${quantity}` : `Remove ${Math.abs(quantity)}`} unit${Math.abs(quantity) === 1 ? '' : 's'} ${quantity >= 0 ? 'to' : 'from'} ${name}. This is recorded against the seller who owns the product, with your name on it.`
              : `Set the on-hand quantity of ${name} to ${quantity}. This is recorded against the seller who owns the product, with your name on it.`
        }
        confirmLabel="Apply correction"
        loading={adjust.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={submit}
        testID="admin-inventory-correct-confirm"
      />
    </View>
  );
}

function Inventory() {
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [adjustingId, setAdjustingId] = useState<string | null>(null);

  const query = useAdminInventory({ page, limit: 20, ...(lowStockOnly && { lowStockOnly: true }) });

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-inventory">
      <AdminIntro
        title="Inventory"
        description="Stock across every seller. A correction here runs the same checks a seller's own adjustment does — it cannot push on-hand below what live orders have reserved."
      />

      <Checkbox
        label="Low stock only"
        checked={lowStockOnly}
        onChange={(next) => {
          setLowStockOnly(next);
          setPage(1);
        }}
        testID="admin-inventory-low-stock"
      />

      <ListStatus
        query={query}
        label="inventory"
        emptyTitle="Nothing to show"
        emptyDescription={lowStockOnly ? 'No products are below their threshold.' : 'No inventory records yet.'}
        testID="admin-inventory"
      />

      {query.data?.items.map((entry) => {
        const adjusting = adjustingId === entry.id;
        // The website's own test for "low", on the figures the server sent.
        const low = entry.lowStockThreshold > 0 && entry.totals.available <= entry.lowStockThreshold;

        return (
          <Card key={entry.id} style={{ gap: spacing.md }} testID={`admin-inventory-${entry.productId}`}>
            <View style={{ gap: spacing.xs }}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>
                  {entry.product?.name ?? 'Product'}
                </AppText>
                {low ? <Badge tone="warning" label="low" /> : null}
              </Row>
              <AppText variant="caption" color={colors.muted} testID={`admin-inventory-${entry.productId}-totals`}>
                {entry.product?.sku ? `${entry.product.sku} · ` : ''}
                {entry.totals.available} available · {entry.totals.reserved} reserved · {entry.totals.onHand} on hand
              </AppText>
            </View>

            {adjusting ? (
              <CorrectionPanel entry={entry} onClose={() => setAdjustingId(null)} />
            ) : (
              <Button
                title="Correct"
                variant="secondary"
                size="sm"
                onPress={() => setAdjustingId(entry.id)}
                testID={`admin-inventory-${entry.productId}-correct`}
              />
            )}
          </Card>
        );
      })}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="products" testID="admin-inventory-pager" />
    </AdminScroll>
  );
}

export default function AdminInventoryScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Inventory' }} />
      <AdminGate permission={PERMISSIONS.INVENTORY_MANAGE}>
        <Inventory />
      </AdminGate>
    </>
  );
}
