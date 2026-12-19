import React, { useEffect, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { useRouter } from 'expo-router';
import { Alert, AppText, Button, Input, Loading, Row, colors, radius, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import { formatMoney } from '../../lib/money';
import { useWholesaleProduct, useWholesaleProducts } from '../../features/b2b/useB2B';
import { listingImage, lowestWholesalePrice, unitLabel } from '../../features/b2b/display';
import type { WholesaleProduct } from '../../features/b2b/types';
import { LoadError, Overline, Thumb } from './bits';

const RESULTS = 8;

/** "SKU … · Minimum order 50 pieces · From ₹180.00 / piece" — the terms a buyer compares. */
function termsLine(product: WholesaleProduct): string {
  const { b2b } = product;
  const from = lowestWholesalePrice(b2b);
  return [
    product.sku ? `SKU ${product.sku}` : null,
    b2b?.moq != null ? `Minimum order ${b2b.moq} ${unitLabel(b2b, b2b.moq)}` : null,
    from != null ? `From ${formatMoney(from)} / ${unitLabel(b2b)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Choose one wholesale product for an RFQ item — the phone's
 * `WholesaleProductPicker`.
 *
 * It reads the same wholesale catalogue as the discovery screen, so it can only
 * ever offer what the server already considers visible to a B2B buyer, and
 * asks only for listings open to quote requests (`rfqEnabled`).
 *
 * ONE SUPPLIER PER REQUEST. Once the request has a supplier (any item with a
 * product), the caller passes it as `sellerId` and every search — a new item's,
 * or "Change product" on any item — is narrowed to that supplier's listings,
 * server-side. The picker says so, and says what to do for a product from
 * another supplier: a separate request. `excludeIds` are the products already
 * on other items; they are shown as added rather than offered twice.
 *
 * CHANGE PRODUCT keeps the current product until another is selected; Cancel
 * goes back to it. Selecting hands the caller the whole product, so it can keep
 * the item's other details and adjust the quantity to the new minimum.
 *
 * Search runs as the buyer types (after a pause), on Search and on the
 * keyboard's search key.
 */
export function WholesaleProductPicker({
  value,
  onSelect,
  onResolved,
  sellerId = null,
  excludeIds = [],
  error,
  inputRef,
  testID,
}: {
  value: string;
  onSelect: (productId: string | null, product: WholesaleProduct | null) => void;
  /** A prefilled id resolves after mount; the caller needs the product. */
  onResolved?: (product: WholesaleProduct) => void;
  sellerId?: string | null;
  excludeIds?: string[];
  /** This item's product problem — a red frame and the message under it. */
  error?: string;
  /** The search field, for a screen that takes the buyer to it. */
  inputRef?: React.Ref<TextInput>;
  testID: string;
}) {
  const router = useRouter();
  const selected = useWholesaleProduct(value || null);
  const [changing, setChanging] = useState(false);
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const searching = !value || changing;
  const results = useWholesaleProducts(
    { q: query, seller: sellerId ?? undefined, rfqEnabled: true, page: 1, limit: RESULTS },
    searching,
  );

  const resolved = selected.data;
  const resolvedId = resolved?.id;
  useEffect(() => {
    if (resolved && onResolved) onResolved(resolved);
    // Told once per product resolved; the caller's handler is a new function each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedId]);

  // Search as the buyer types, once they pause.
  useEffect(() => {
    const next = term.trim();
    if (next === query) return undefined;
    const timer = setTimeout(() => setQuery(next), 350);
    return () => clearTimeout(timer);
  }, [term, query]);

  const errorText = error ? (
    <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite" testID={`${testID}-error`}>
      {error}
    </AppText>
  ) : null;
  const frame = [{ gap: spacing.sm }, error ? styles.invalid : null];

  if (value && !changing) {
    if (selected.isPending) return <Loading label="Loading the selected product…" />;

    if (selected.isError || !resolved) {
      return (
        <View style={frame}>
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
          {errorText}
        </View>
      );
    }

    return (
      <View style={frame}>
        <View style={styles.selected} testID={`${testID}-selected`}>
          <Row gap={spacing.md} style={{ alignItems: 'flex-start' }}>
            <Thumb src={listingImage(resolved)} size={56} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Overline>Selected product</Overline>
              <AppText variant="bodyStrong">{resolved.name ?? 'Product'}</AppText>
              <AppText variant="caption" color={colors.muted}>
                {termsLine(resolved)}
              </AppText>
              {resolved.b2b && !resolved.b2b.rfqEnabled ? (
                <AppText variant="caption" color={colors.danger}>
                  This supplier is not taking quote requests for it.
                </AppText>
              ) : null}
            </View>
          </Row>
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
              onPress={() => {
                setTerm('');
                setQuery('');
                setChanging(true);
              }}
              testID={`${testID}-change`}
            />
          </Row>
        </View>
        {errorText}
      </View>
    );
  }

  const search = () => setQuery(term.trim());
  // The catalogue hook keeps the previous answer on screen while the next one
  // loads. Here that answer may be ANOTHER search's — another supplier's
  // listings — so it is never offered: the list waits for its own answer, and
  // anything not from the request's supplier is dropped regardless.
  const stale = results.isPlaceholderData;
  const items = stale
    ? []
    : (results.data?.items ?? []).filter((entry) => !sellerId || entry.seller === sellerId);
  const total = stale ? 0 : Math.max(results.data?.pagination?.total ?? 0, items.length);

  const emptyMessage = sellerId
    ? `${query ? 'No matching wholesale products from this supplier.' : 'This supplier has no other wholesale products open to quote requests.'} A product from another supplier needs a separate quotation request.`
    : query
      ? 'No matching wholesale products.'
      : 'No wholesale products are open to quote requests yet.';

  return (
    <View style={frame}>
      <Input
        label={changing ? 'Find a replacement product' : 'Find a product'}
        placeholder="Name, brand or SKU"
        value={term}
        onChangeText={setTerm}
        returnKeyType="search"
        onSubmitEditing={search}
        autoCorrect={false}
        maxLength={120}
        inputRef={inputRef}
        testID={`${testID}-search`}
      />
      <Row gap={spacing.sm}>
        <View style={{ flex: 1 }}>
          <Button title="Search" variant="secondary" size="sm" onPress={search} testID={`${testID}-search-submit`} />
        </View>
        {changing ? (
          <View style={{ flex: 1 }}>
            <Button
              title="Cancel"
              variant="ghost"
              size="sm"
              onPress={() => setChanging(false)}
              testID={`${testID}-cancel`}
            />
          </View>
        ) : null}
      </Row>

      {sellerId ? (
        <AppText variant="caption" color={colors.muted} testID={`${testID}-same-supplier`}>
          Showing products from this request’s supplier only. A quotation request goes to one supplier — for a
          product from another supplier, send a separate request.
        </AppText>
      ) : null}

      {results.isPending || stale ? <Loading label="Loading wholesale products…" /> : null}

      {results.isError ? (
        <LoadError
          title="Could not load wholesale products"
          error={results.error as ApiError}
          onRetry={() => void results.refetch()}
        />
      ) : null}

      {results.isSuccess && !stale && items.length === 0 ? (
        <AppText variant="small" color={colors.muted} testID={`${testID}-empty`}>
          {emptyMessage}
        </AppText>
      ) : null}

      {items.length > 0 ? (
        <View style={styles.results}>
          {items.map((product, index) => {
            const added = excludeIds.includes(product.id) || product.id === value;
            return (
              <View key={product.id} style={[styles.result, index > 0 && styles.ruled]}>
                <Thumb src={listingImage(product)} size={44} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText variant="smallStrong">{product.name ?? 'Product'}</AppText>
                  <AppText variant="caption" color={colors.muted}>
                    {termsLine(product)}
                  </AppText>
                </View>
                <Button
                  title={added ? 'Added' : 'Select'}
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  disabled={added}
                  onPress={() => {
                    setChanging(false);
                    setTerm('');
                    setQuery('');
                    onSelect(product.id, product);
                  }}
                  accessibilityHint={
                    added ? 'Already in this request' : `Selects ${product.name ?? 'this product'}`
                  }
                  testID={`${testID}-select-${product.id}`}
                />
              </View>
            );
          })}
        </View>
      ) : null}

      {total > items.length ? (
        <AppText variant="caption" color={colors.muted}>
          Showing {items.length} of {total}. Search by name, brand or SKU to find the one you need.
        </AppText>
      ) : null}

      {errorText}
    </View>
  );
}

const styles = StyleSheet.create({
  selected: { backgroundColor: colors.surfaceMuted, borderRadius: radius.lg, padding: spacing.md, gap: 2 },
  invalid: { borderWidth: 1, borderColor: colors.danger, borderRadius: radius.lg, padding: spacing.sm },
  results: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, backgroundColor: colors.surface },
  result: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.sm },
  ruled: { borderTopWidth: 1, borderTopColor: colors.border },
});

export default WholesaleProductPicker;
