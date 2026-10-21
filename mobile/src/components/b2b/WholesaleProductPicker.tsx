import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Alert, AppText, Button, Input, Loading, Row, colors, radius, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import { formatMoney } from '../../lib/money';
import { useWholesaleProduct, useWholesaleProducts } from '../../features/b2b/useB2B';
import { lowestWholesalePrice } from '../../features/b2b/display';
import type { WholesaleProduct } from '../../features/b2b/types';
import { LoadError, Overline } from './bits';

/**
 * Choose one wholesale product for an RFQ line — the phone's
 * `WholesaleProductPicker`.
 *
 * It reads the same wholesale catalogue as the discovery screen, so it can only
 * ever offer what the server already considers visible to a B2B buyer; nothing
 * here decides visibility.
 *
 * ONE SUPPLIER PER REQUEST. The server refuses an RFQ whose lines span two
 * suppliers. Once another line has a product, the caller passes that supplier
 * as `sellerId` and the picker narrows to it, so the refusal is not something a
 * buyer has to discover.
 *
 * Search runs on an explicit Search (or the keyboard's search key), never per
 * keystroke.
 */
export function WholesaleProductPicker({
  value,
  onSelect,
  onResolved,
  sellerId = null,
  testID,
}: {
  value: string;
  onSelect: (productId: string | null, product: WholesaleProduct | null) => void;
  /** A prefilled id resolves after mount; the caller needs its supplier. */
  onResolved?: (product: WholesaleProduct) => void;
  sellerId?: string | null;
  testID: string;
}) {
  const router = useRouter();
  const selected = useWholesaleProduct(value || null);
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const results = useWholesaleProducts(
    { q: query, seller: sellerId ?? undefined, page: 1, limit: 6 },
    !value,
  );

  const resolved = selected.data;
  const resolvedId = resolved?.id;
  useEffect(() => {
    if (resolved && onResolved) onResolved(resolved);
    // Told once per product resolved; the caller's handler is a new function each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedId]);

  if (value) {
    if (selected.isPending) return <Loading label="Loading the selected product…" />;

    if (selected.isError || !resolved) {
      return (
        <Alert tone="danger" title="That product is not available for wholesale">
          <AppText variant="small" color={colors.inkSoft}>
            It may have been withdrawn, or it is not offered to wholesale buyers.
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Choose another product"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={() => onSelect(null, null)}
              testID={`${testID}-change`}
            />
          </View>
        </Alert>
      );
    }

    const from = lowestWholesalePrice(resolved.b2b);

    return (
      <View style={styles.selected} testID={`${testID}-selected`}>
        <Overline>Selected product</Overline>
        <AppText variant="bodyStrong">{resolved.name ?? 'Product'}</AppText>
        <AppText variant="caption" color={colors.muted}>
          SKU {resolved.sku ?? '—'}
          {resolved.b2b?.moq != null ? ` · Minimum order ${resolved.b2b.moq} ${resolved.b2b.moqUnit ?? 'units'}` : ''}
          {from != null ? ` · From ${formatMoney(from)}` : ''}
        </AppText>
        {resolved.b2b && !resolved.b2b.rfqEnabled ? (
          <AppText variant="caption" color={colors.danger}>
            This supplier is not taking quote requests for it.
          </AppText>
        ) : null}
        <Row gap={spacing.sm} style={{ marginTop: spacing.sm, flexWrap: 'wrap' }}>
          <Button
            title="Details"
            variant="ghost"
            size="sm"
            fullWidth={false}
            onPress={() => router.push(`/b2b/product/${resolved.id}` as never)}
            testID={`${testID}-details`}
          />
          <Button
            title="Change product"
            variant="secondary"
            size="sm"
            fullWidth={false}
            onPress={() => onSelect(null, null)}
            testID={`${testID}-change`}
          />
        </Row>
      </View>
    );
  }

  const search = () => setQuery(term.trim());
  const items = results.data?.items ?? [];

  return (
    <View style={{ gap: spacing.sm }}>
      <Input
        label="Find a product"
        placeholder="Name, brand or SKU"
        value={term}
        onChangeText={setTerm}
        returnKeyType="search"
        onSubmitEditing={search}
        autoCorrect={false}
        maxLength={120}
        testID={`${testID}-search`}
      />
      <Button title="Search" variant="secondary" size="sm" onPress={search} testID={`${testID}-search-submit`} />

      {sellerId ? (
        <AppText variant="caption" color={colors.muted}>
          Showing products from the same supplier — a request goes to one supplier.
        </AppText>
      ) : null}

      {results.isPending ? <Loading label="Loading wholesale products…" /> : null}

      {results.isError ? (
        <LoadError
          title="Could not load wholesale products"
          error={results.error as ApiError}
          onRetry={() => void results.refetch()}
        />
      ) : null}

      {results.isSuccess && items.length === 0 ? (
        <AppText variant="small" color={colors.muted}>
          {query ? `No wholesale products match “${query}”.` : 'No wholesale products are listed yet.'}
        </AppText>
      ) : null}

      {items.length > 0 ? (
        <View style={styles.results}>
          {items.map((product, index) => (
            <View key={product.id} style={[styles.result, index > 0 && styles.ruled]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant="smallStrong">{product.name ?? 'Product'}</AppText>
                <AppText variant="caption" color={colors.muted}>
                  SKU {product.sku ?? '—'}
                  {product.b2b?.moq != null
                    ? ` · Minimum order ${product.b2b.moq} ${product.b2b.moqUnit ?? 'units'}`
                    : ''}
                </AppText>
              </View>
              <Button
                title="Select"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => onSelect(product.id, product)}
                accessibilityHint={`Selects ${product.name ?? 'this product'}`}
                testID={`${testID}-select-${product.id}`}
              />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  selected: { backgroundColor: colors.surfaceMuted, borderRadius: radius.lg, padding: spacing.md, gap: 2 },
  results: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, backgroundColor: colors.surface },
  result: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.sm },
  ruled: { borderTopWidth: 1, borderTopColor: colors.border },
});

export default WholesaleProductPicker;
