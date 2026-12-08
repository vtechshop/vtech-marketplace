import React from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { AppText, Button, colors, fonts, radius, spacing, touchTarget } from '../../ui';
import { useTabBarClearance } from '../../components/floatingTabBar';
import { useCanAskAssistant } from './useAssistant';

/**
 * The floating "Ask AI" button — the website's, at the foot of Home, just above
 * the floating tab bar. Only for a signed-in shopper; for anyone else there is
 * nothing to draw.
 */
export function AskAiButton() {
  const router = useRouter();
  const canAsk = useCanAskAssistant();
  const tabBarClearance = useTabBarClearance();
  if (!canAsk) return null;

  return (
    <Pressable
      onPress={() => router.push('/assistant')}
      accessibilityRole="button"
      accessibilityLabel="Ask AI"
      style={({ pressed }) => [
        styles.button,
        { bottom: tabBarClearance },
        pressed && { backgroundColor: colors.primaryPressed },
      ]}
      testID="assistant-open"
    >
      <SymbolView
        name={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }}
        size={20}
        tintColor={colors.onPrimary}
        fallback={null}
      />
      <AppText variant="bodyStrong" color={colors.onPrimary} style={{ fontFamily: fonts.sansBold }}>
        Ask AI
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  callout: {
    gap: spacing.sm,
    alignItems: 'flex-start',
    borderWidth: 1,
    borderColor: colors.brandBorder,
    backgroundColor: colors.brandSurface,
    borderRadius: radius.lg,
    padding: spacing.lg,
  },
  button: {
    position: 'absolute',
    right: spacing.lg,
    zIndex: 2,
    minHeight: touchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.lg + 2,
    borderRadius: touchTarget / 2,
    backgroundColor: colors.primary,
    ...Platform.select({
      android: { elevation: 6 },
      default: {
        shadowColor: '#121e1f',
        shadowOpacity: 0.2,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 4 },
      },
    }),
  },
});

/**
 * Contact's "Ask AI" — the website's callout on its Contact page. Only for a
 * signed-in shopper; the support channels below it are for everyone.
 */
export function AskAiCallout() {
  const router = useRouter();
  const canAsk = useCanAskAssistant();
  if (!canAsk) return null;

  return (
    <View style={styles.callout} testID="contact-ask-ai-card">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <SymbolView
          name={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }}
          size={20}
          tintColor={colors.primary}
          fallback={null}
        />
        <AppText variant="bodyStrong">Ask AI</AppText>
      </View>
      <AppText variant="small" color={colors.inkSoft}>
        Instant answers about products, your orders, delivery and refunds. AI answers may not always be correct.
      </AppText>
      <Button title="Ask AI" onPress={() => router.push('/assistant')} fullWidth={false} testID="contact-ask-ai" />
    </View>
  );
}
