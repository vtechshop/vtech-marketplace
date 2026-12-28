import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import {
  useCategoryPicker,
  useProductPicker,
  type PickedCategory,
  type PickedProduct,
} from '../../features/ads/useAds';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { AppText, Badge, Input, Row, colors, radius, spacing } from '../../ui';

/**
 * ==========================================================================
 *  PRODUCT AND CATEGORY PICKERS — `features/vendor/ProductPicker.jsx`
 * ==========================================================================
 *
 * A typeahead where a form would otherwise want a 24-character id.
 *
 * IT SEARCHES THE SERVER, NOT A LOADED LIST. The endpoint returns a handful of
 * rows and the term is debounced, so typing a word is one request rather than
 * one per keystroke.
 *
 * IT IS A CONVENIENCE, NOT A PERMISSION. The endpoint lists only this seller's
 * own products, but nothing downstream trusts that: every route that receives
 * the chosen id re-checks ownership, lifecycle and channel. Which is why an
 * ineligible product is shown DISABLED rather than hidden — "this one is still
 * a draft" is a better answer than a product the seller knows they have simply
 * not being in the list.
 *
 * The results open in the flow of the form, under the field, rather than in a
 * floating layer: on a phone the keyboard is already covering half the screen,
 * and a list that scrolls with the page is the one that stays reachable.
 */

/** The chosen thing, with the way to choose another. */
function Chosen({
  label,
  title,
  detail,
  hint,
  onChange,
  testID,
}: {
  label: string;
  title: string;
  detail?: string | null;
  hint?: string;
  onChange: () => void;
  testID: string;
}) {
  return (
    <View style={styles.field}>
      <AppText variant="smallStrong">{label}</AppText>
      <Row justify="space-between" style={styles.chosen}>
        <View style={{ flex: 1 }}>
          <AppText variant="body" numberOfLines={1} testID={`${testID}-selected`}>
            {title}
          </AppText>
          {detail ? (
            <AppText variant="caption" color={colors.muted} numberOfLines={1}>
              {detail}
            </AppText>
          ) : null}
        </View>
        <Pressable
          onPress={onChange}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={`Change ${label.toLowerCase()}`}
          testID={`${testID}-change`}
        >
          <AppText variant="smallStrong" color={colors.primary}>
            Change
          </AppText>
        </Pressable>
      </Row>
      {hint ? (
        <AppText variant="caption" color={colors.muted}>
          {hint}
        </AppText>
      ) : null}
    </View>
  );
}

function Results({ children }: { children: React.ReactNode }) {
  return <View style={styles.results}>{children}</View>;
}

function Searching() {
  return (
    <Row style={styles.note}>
      <ActivityIndicator size="small" color={colors.primary} />
      <AppText variant="small" color={colors.muted}>
        Searching…
      </AppText>
    </Row>
  );
}

export function ProductPicker({
  value,
  onChange,
  label = 'Product',
  channel,
  sellableOnly = false,
  error,
  hint,
  testID = 'product-picker',
}: {
  /** The chosen product's id, or '' for none. */
  value: string;
  /** The product picked is passed too (SaaS S6b: a list can show its name). */
  onChange: (productId: string | null, product?: PickedProduct) => void;
  label?: string;
  channel?: 'B2C' | 'B2B';
  /** For pickers where a draft would be a dead end — a campaign, say. */
  sellableOnly?: boolean;
  error?: string;
  hint?: string;
  testID?: string;
}) {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<PickedProduct | null>(null);

  const debounced = useDebouncedValue(term.trim());
  const query = useProductPicker({ q: debounced, channel, sellableOnly }, open);
  const products = query.data?.products ?? [];

  if (selected || value) {
    return (
      <Chosen
        label={label}
        // A product chosen in an earlier session is known here only by its id.
        title={selected?.name ?? value}
        detail={selected?.sku}
        hint={hint}
        testID={testID}
        onChange={() => {
          setSelected(null);
          onChange(null);
          setOpen(true);
        }}
      />
    );
  }

  return (
    <View>
      <Input
        label={label}
        value={term}
        placeholder="Search your products by name or SKU"
        onChangeText={(text) => {
          setTerm(text);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        error={error}
        hint={hint}
        testID={`${testID}-search`}
      />

      {open ? (
        <Results>
          {query.isFetching ? <Searching /> : null}

          {query.isError ? (
            <AppText variant="small" color={colors.danger} style={styles.note}>
              {query.error.message}
            </AppText>
          ) : null}

          {!query.isFetching && !query.isError && products.length === 0 ? (
            <AppText variant="small" color={colors.muted} style={styles.note}>
              {debounced ? 'No products match that.' : 'Start typing to find one of your products.'}
            </AppText>
          ) : null}

          {products.map((product) => {
            const disabled = sellableOnly && !product.sellable;
            return (
              <Pressable
                key={product.id}
                disabled={disabled}
                onPress={() => {
                  setSelected(product);
                  setTerm('');
                  setOpen(false);
                  onChange(product.id, product);
                }}
                accessibilityRole="button"
                accessibilityLabel={product.name}
                accessibilityState={{ disabled }}
                testID={`${testID}-option-${product.id}`}
                style={({ pressed }) => [styles.option, disabled && { opacity: 0.55 }, pressed && styles.pressed]}
              >
                <View style={styles.thumbnail}>
                  {product.thumbnail ? (
                    <Image
                      source={{ uri: product.thumbnail }}
                      style={StyleSheet.absoluteFill}
                      contentFit="cover"
                      accessibilityIgnoresInvertColors
                    />
                  ) : null}
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="small" numberOfLines={1}>
                    {product.name}
                  </AppText>
                  <AppText variant="caption" color={colors.muted} numberOfLines={1}>
                    {[product.sku, product.brand].filter(Boolean).join(' · ')}
                  </AppText>
                </View>
                {!product.sellable ? <Badge label={product.status} tone="warning" /> : null}
              </Pressable>
            );
          })}
        </Results>
      ) : null}
    </View>
  );
}

/**
 * The category a campaign advertises in.
 *
 * The website's form asks for the category's id; the same server offers
 * `/vendor/pickers/categories` for exactly this, so the phone — where nobody
 * can paste a 24-character id — searches by name and sends the id it is given.
 */
export function CategoryPicker({
  value,
  onChange,
  label = 'Category',
  error,
  hint,
  testID = 'category-picker',
}: {
  value: string;
  onChange: (categoryId: string | null) => void;
  label?: string;
  error?: string;
  hint?: string;
  testID?: string;
}) {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<PickedCategory | null>(null);

  const debounced = useDebouncedValue(term.trim());
  const query = useCategoryPicker(debounced, open);
  const categories = query.data?.categories ?? [];

  if (selected || value) {
    return (
      <Chosen
        label={label}
        title={selected?.name ?? value}
        detail={selected?.path}
        hint={hint}
        testID={testID}
        onChange={() => {
          setSelected(null);
          onChange(null);
          setOpen(true);
        }}
      />
    );
  }

  return (
    <View>
      <Input
        label={label}
        value={term}
        placeholder="Search categories by name"
        onChangeText={(text) => {
          setTerm(text);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        autoCorrect={false}
        returnKeyType="search"
        error={error}
        hint={hint}
        testID={`${testID}-search`}
      />

      {open ? (
        <Results>
          {query.isFetching ? <Searching /> : null}

          {query.isError ? (
            <AppText variant="small" color={colors.danger} style={styles.note}>
              {query.error.message}
            </AppText>
          ) : null}

          {!query.isFetching && !query.isError && categories.length === 0 ? (
            <AppText variant="small" color={colors.muted} style={styles.note}>
              {debounced ? 'No categories match that.' : 'Start typing to find a category.'}
            </AppText>
          ) : null}

          {categories.map((category) => (
            <Pressable
              key={category.id}
              onPress={() => {
                setSelected(category);
                setTerm('');
                setOpen(false);
                onChange(category.id);
              }}
              accessibilityRole="button"
              accessibilityLabel={category.name}
              testID={`${testID}-option-${category.id}`}
              style={({ pressed }) => [styles.option, pressed && styles.pressed]}
            >
              <View style={{ flex: 1 }}>
                <AppText variant="small" numberOfLines={1}>
                  {category.name}
                </AppText>
                {category.path ? (
                  <AppText variant="caption" color={colors.muted} numberOfLines={1}>
                    {category.path}
                  </AppText>
                ) : null}
              </View>
            </Pressable>
          ))}
        </Results>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6, marginBottom: spacing.md },
  chosen: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.md,
  },
  results: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    marginTop: -spacing.sm,
    marginBottom: spacing.md,
    overflow: 'hidden',
  },
  note: { paddingHorizontal: spacing.md, paddingVertical: spacing.md },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  pressed: { backgroundColor: colors.brandSurface },
  thumbnail: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceSunken,
    overflow: 'hidden',
  },
});
