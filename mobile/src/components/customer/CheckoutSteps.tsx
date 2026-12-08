import React from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText, colors, spacing } from '../../ui';

/**
 * ==========================================================================
 *  WHERE YOU ARE IN CHECKOUT — `components/layout/CheckoutSteps.jsx`
 * ==========================================================================
 *
 * The website's three steps, in its order and its words: Cart, Details,
 * Payment. A step that is behind is ticked in the brand's colour; the one the
 * shopper is on is the dark one, named in bold; the ones ahead are quiet.
 *
 * IT SHOWS; IT DOES NOT STEER. Nothing here can be tapped, so it cannot skip a
 * step or send anyone backwards — each screen still has its own way forward,
 * and the server still decides whether an order can be placed or paid for.
 * It also holds no state of its own: a screen says which step it is.
 *
 * One line, and it stays one line on a narrow phone: the three names share the
 * width and the rules between them take up the slack.
 */
export const CHECKOUT_STEPS = ['Cart', 'Details', 'Payment'] as const;

/** The website's `current` for each screen. */
export const CHECKOUT_STEP = { cart: 0, details: 1, payment: 2 } as const;

export function CheckoutSteps({ current }: { current: number }) {
  return (
    <View
      style={styles.row}
      accessibilityRole="progressbar"
      accessibilityLabel={`Checkout progress: step ${current + 1} of ${CHECKOUT_STEPS.length}, ${CHECKOUT_STEPS[current] ?? ''}`}
      testID="checkout-steps"
    >
      {CHECKOUT_STEPS.map((label, index) => {
        const done = index < current;
        const here = index === current;

        return (
          <React.Fragment key={label}>
            <View
              style={styles.step}
              accessibilityState={{ selected: here }}
              testID={`checkout-step-${index}`}
            >
              <View style={[styles.dot, done && styles.dotDone, here && styles.dotHere]}>
                <AppText
                  variant="caption"
                  color={done || here ? colors.onPrimary : colors.muted}
                  style={{ fontWeight: '700', fontVariant: ['tabular-nums'] }}
                >
                  {done ? '✓' : index + 1}
                </AppText>
              </View>
              <AppText
                variant={here ? 'smallStrong' : 'small'}
                color={here ? colors.ink : colors.muted}
                numberOfLines={1}
                style={{ flexShrink: 1 }}
              >
                {label}
              </AppText>
            </View>
            {index < CHECKOUT_STEPS.length - 1 ? <View style={styles.rule} /> : null}
          </React.Fragment>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  step: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  dot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceSunken,
  },
  dotDone: { backgroundColor: colors.primary },
  dotHere: { backgroundColor: colors.ink },
  // Takes whatever width the names leave, down to a sliver.
  rule: { flexGrow: 1, flexShrink: 1, minWidth: 8, height: 1, backgroundColor: colors.borderStrong },
});

export default CheckoutSteps;
