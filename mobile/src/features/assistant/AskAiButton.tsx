import React from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { AppText, Button, colors, radius, spacing } from '../../ui';
import { ASK_AI_BUTTON, TAB_BAR, useBottomInset } from '../../components/floatingTabBar';
import { useCanAskAssistant } from './useAssistant';

/**
 * The round "Ask AI" button, beside the floating tab bar at its right — where
 * the big shopping apps keep their assistant — on every tab. Only for a
 * signed-in shopper; for anyone else there is nothing to draw, and the bar
 * keeps its full width (see `floatingTabBarStyle`).
 */
export function AskAiButton() {
  const router = useRouter();
  const canAsk = useCanAskAssistant();
  const bottomInset = useBottomInset();
  if (!canAsk) return null;

  return (
    <Pressable
      onPress={() => router.push('/assistant')}
      accessibilityRole="button"
      accessibilityLabel="Ask AI"
      hitSlop={spacing.xs}
      style={({ pressed }) => [
        styles.button,
        { bottom: bottomInset + TAB_BAR.lift },
        pressed && { backgroundColor: colors.primaryPressed },
      ]}
      testID="assistant-open"
    >
      <SymbolView
        name={{ ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' }}
        size={30}
        tintColor={colors.onPrimary}
        // Where a platform has no symbol, still say what the button is.
        fallback={
          <AppText variant="bodyStrong" color={colors.onPrimary}>
            AI
          </AppText>
        }
      />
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
    right: TAB_BAR.side,
    zIndex: 2,
    width: ASK_AI_BUTTON.size,
    height: ASK_AI_BUTTON.size,
    borderRadius: ASK_AI_BUTTON.size / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    // The amber ring sets it apart from the bar beside it.
    borderWidth: 3,
    borderColor: colors.accent,
    ...Platform.select({
      android: { elevation: 10 },
      default: {
        shadowColor: '#121e1f',
        shadowOpacity: 0.2,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 6 },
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
