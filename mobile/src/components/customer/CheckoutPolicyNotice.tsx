import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { AppText, colors, typography } from '../../ui';

/**
 * The line above "Place order" — `pages/Checkout.jsx`, word for word: what the
 * buyer agrees to by placing the order, each policy a link to its screen here.
 *
 * It changes nothing about placing the order; the policies are public screens,
 * so a link opens on top of checkout and Back returns to it.
 */
const LINKS = {
  terms: { label: 'Terms & Conditions', href: '/legal/terms', testID: 'checkout-policy-terms' },
  cancellation: { label: 'Cancellation Policy', href: '/legal/cancellation-policy', testID: 'checkout-policy-cancellation' },
  refund: { label: 'Refund Policy', href: '/legal/refund-policy', testID: 'checkout-policy-refund' },
  returnReplacement: {
    label: 'Return & Replacement Policy',
    href: '/legal/return-replacement-policy',
    testID: 'checkout-policy-return-replacement',
  },
} as const;

export function CheckoutPolicyNotice() {
  const router = useRouter();

  const link = (key: keyof typeof LINKS) => {
    const entry = LINKS[key];
    return (
      <Text
        style={styles.link}
        accessibilityRole="link"
        onPress={() => router.push(entry.href as never)}
        testID={entry.testID}
      >
        {entry.label}
      </Text>
    );
  };

  return (
    <AppText variant="caption" color={colors.muted} style={{ textAlign: 'center' }} testID="checkout-policy-notice">
      By placing this order you agree to the {link('terms')}, and confirm you have read the {link('cancellation')},{' '}
      {link('refund')} and {link('returnReplacement')}.
    </AppText>
  );
}

const styles = StyleSheet.create({
  // The semibold face by NAME as well as by weight, as the legal pages set a link.
  link: {
    fontFamily: typography.smallStrong.fontFamily,
    fontWeight: typography.smallStrong.fontWeight,
    color: colors.primary,
  },
});

export default CheckoutPolicyNotice;
