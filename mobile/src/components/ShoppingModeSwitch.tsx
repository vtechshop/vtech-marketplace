import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter, useSegments } from 'expo-router';
import { useIsMutating } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { AppText, Sheet, colors, radius, spacing } from '../ui';

/**
 * ==========================================================================
 *  RETAIL OR WHOLESALE, IN THE HEADER — `components/layout/ShoppingMode.jsx`
 * ==========================================================================
 *
 * The website's header carries "Shopping: Retail ▾" on every buyer page — the
 * storefront's and the wholesale side's — and opens it to the two modes. On the
 * wholesale side it is the way back to Retail. This is that control on a
 * phone: the same two choices, the same words, the same destinations.
 *
 * IT IS NAVIGATION (`useShoppingMode.js`). The account, its roles, its
 * permissions, its session and its cart are untouched by it. Choosing a mode
 * opens that mode's HOME — Retail the storefront home, Wholesale the wholesale
 * home (`SHOPPING_DESTINATION`) — and nothing is stored: the screen you are on
 * already says which side it belongs to.
 *
 * WHERE: the header of every buyer screen — the tabs, the wholesale side, and
 * every screen opened above the tabs (product, order, checkout, payment, the
 * account pages, notifications, contact, the legal pages) — as the website's
 * header is on every page of its one shell (`AppShell.jsx`).
 *
 * WHO SEES IT: every signed-in account, whatever its roles, outside the seller,
 * affiliate and admin workspaces, which are not shopping. A signed-out visitor
 * is not shown it. Showing it grants nothing: the wholesale screens, and every
 * wholesale endpoint on the server, decide for themselves what this account may
 * see and do — exactly as they did before it was drawn.
 */

export type ShoppingMode = 'retail' | 'b2b';

/** Each mode's home, as on the website: Retail `/`, Wholesale `/b2b`. */
export const SHOPPING_DESTINATION = Object.freeze({ retail: '/', b2b: '/b2b' } as const);

/** Workspaces that are not shopping: the switch stays out of them. */
const WORKSPACES = ['vendor', 'affiliate', 'admin'];

/**
 * Whether the switch applies here, and which mode this screen is in — read from
 * the route alone, as the website reads it from the URL.
 */
export function useShoppingMode(): { visible: boolean; mode: ShoppingMode; onTabs: boolean } {
  const segments = useSegments() as string[];
  const { isAuthenticated } = useAuth();
  const first = segments[0];
  return {
    visible: isAuthenticated && !WORKSPACES.includes(first),
    mode: first === 'b2b' ? 'b2b' : 'retail',
    // A tab, rather than a screen opened above the tabs (a product, an order,
    // checkout, payment, an account page, a legal page).
    onTabs: first === '(tabs)' || first === undefined,
  };
}

const OPTIONS: { mode: ShoppingMode; title: string; description: string }[] = [
  { mode: 'retail', title: 'Retail', description: 'The storefront: cart, checkout and your orders' },
  { mode: 'b2b', title: 'Wholesale', description: 'Bulk pricing • RFQ • Negotiation' },
];

export function ShoppingModeSwitch() {
  const router = useRouter();
  const { visible, mode, onTabs } = useShoppingMode();
  const [open, setOpen] = useState(false);
  /**
   * NOT WHILE SOMETHING IS BEING SAVED. Placing an order, starting or
   * cancelling a payment, changing the cart: each of these, when its answer
   * comes, moves the screen on (to payment, to the gateway, to the order).
   * Leaving in the middle would have that happen behind the side just
   * switched to. Read from the query cache — no request is made. Once the
   * answer is in, the switch works as on the website, which lets a buyer
   * leave checkout and payment like any other page: the order and its
   * payment stay on the server, and "Pay now" on the order picks it up again.
   */
  const saving = useIsMutating() > 0;
  if (!visible) return null;

  const label = mode === 'b2b' ? 'Wholesale' : 'Retail';

  const choose = (next: ShoppingMode) => {
    setOpen(false);
    if (mode === 'b2b') {
      // The wholesale side is a stack above the tabs. Going back DOWN to the
      // screen asked for — rather than pushing another copy on top — keeps
      // Android back meaning what it did before.
      router.dismissTo(SHOPPING_DESTINATION[next] as never);
    } else if (next === 'b2b') {
      // Into the wholesale side; back returns to the screen it was opened from.
      router.push(SHOPPING_DESTINATION.b2b as never);
    } else if (onTabs) {
      // Already retail, on a tab: the storefront home, which is a tab too.
      router.navigate(SHOPPING_DESTINATION.retail as never);
    } else {
      // Already retail, on a screen above the tabs: back down to the tabs'
      // Home — the tabs that are already there, not a second set.
      router.dismissTo(SHOPPING_DESTINATION.retail as never);
    }
  };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        disabled={saving}
        accessibilityRole="button"
        accessibilityLabel={`Shopping: ${label}`}
        accessibilityHint="Choose retail or wholesale shopping"
        accessibilityState={{ expanded: open, disabled: saving }}
        hitSlop={6}
        style={({ pressed }) => [styles.pill, pressed && styles.pillPressed, saving && styles.pillOff]}
        testID="shopping-mode-switch"
      >
        <AppText variant="smallStrong" color={colors.onPrimary} numberOfLines={1}>
          {label}
        </AppText>
        <AppText variant="smallStrong" color={colors.onPrimary} accessibilityElementsHidden>
          ▾
        </AppText>
      </Pressable>

      <Sheet open={open} onClose={() => setOpen(false)} title="Shopping" testID="shopping-mode-sheet">
        <View style={{ gap: spacing.sm }}>
          {OPTIONS.map((option) => {
            const current = option.mode === mode;
            return (
              <Pressable
                key={option.mode}
                onPress={() => choose(option.mode)}
                accessibilityRole="link"
                accessibilityLabel={current ? `${option.title}, current` : option.title}
                accessibilityHint={option.description}
                accessibilityState={{ selected: current }}
                style={({ pressed }) => [
                  styles.option,
                  current && styles.optionCurrent,
                  pressed && styles.optionPressed,
                ]}
                testID={`shopping-mode-${option.mode}`}
              >
                <View style={styles.optionHead}>
                  <AppText variant="bodyStrong" color={colors.ink}>
                    {option.title}
                  </AppText>
                  {current ? (
                    <AppText
                      variant="overline"
                      color={colors.primaryDeep}
                      style={{ textTransform: 'uppercase' }}
                      testID={`shopping-mode-${option.mode}-current`}
                    >
                      Current
                    </AppText>
                  ) : null}
                </View>
                <AppText variant="caption" color={colors.muted}>
                  {option.description}
                </AppText>
              </Pressable>
            );
          })}
        </View>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.brandBorder,
    backgroundColor: colors.primaryPressed,
    marginRight: spacing.xs,
  },
  pillPressed: { backgroundColor: colors.primaryDeep },
  pillOff: { opacity: 0.5 },
  option: {
    minHeight: 64,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    gap: 2,
  },
  optionCurrent: { backgroundColor: colors.brandSurface, borderColor: colors.brandBorder },
  optionPressed: { backgroundColor: colors.surfaceMuted },
  optionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
});

export default ShoppingModeSwitch;
