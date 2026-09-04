import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { colors, radius, spacing, shadow, touchTarget, typography } from './theme';

/**
 * ==========================================================================
 *  MOBILE COMPONENT LIBRARY  (Phase P6)
 * ==========================================================================
 *
 * Every screen is built from these, so the rules below hold everywhere rather
 * than wherever somebody remembered them:
 *
 *   - nothing tappable is smaller than 48dp (or carries hitSlop to compensate)
 *   - every control has an accessibility role and label
 *   - loading, empty and error are FIRST-CLASS states with real components,
 *     not a spinner someone added later
 *   - a disabled control looks disabled and announces itself as disabled
 */

/* ========================================================================== *
 * Text
 * ========================================================================== */

type TextVariant = keyof typeof typography;

export function AppText({
  variant = 'body',
  color = colors.ink,
  style,
  children,
  ...rest
}: {
  variant?: TextVariant;
  color?: string;
  style?: object;
  children: React.ReactNode;
} & React.ComponentProps<typeof Text>) {
  return (
    <Text {...rest} style={[typography[variant], { color }, style]}>
      {children}
    </Text>
  );
}

/* ========================================================================== *
 * Button
 * ========================================================================== */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  fullWidth = true,
  accessibilityHint,
  testID,
}: {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  accessibilityHint?: string;
  testID?: string;
}) {
  // A loading button is disabled. Otherwise a double tap submits twice, which
  // on a checkout screen means two orders.
  const isDisabled = disabled || loading;

  const palette: Record<ButtonVariant, { bg: string; fg: string; border?: string }> = {
    primary: { bg: colors.primary, fg: colors.onPrimary },
    secondary: { bg: colors.surface, fg: colors.ink, border: colors.borderStrong },
    ghost: { bg: 'transparent', fg: colors.ink },
    danger: { bg: colors.danger, fg: colors.onPrimary },
  };
  const tone = palette[variant];

  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: tone.bg,
          borderColor: tone.border ?? 'transparent',
          borderWidth: tone.border ? 1 : 0,
          opacity: isDisabled ? 0.5 : pressed ? 0.85 : 1,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
          paddingHorizontal: fullWidth ? spacing.lg : spacing.xl,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={tone.fg} />
      ) : (
        <Text style={[typography.bodyStrong, { color: tone.fg }]}>{title}</Text>
      )}
    </Pressable>
  );
}

/* ========================================================================== *
 * Input
 * ========================================================================== */

export function Input({
  label,
  error,
  hint,
  testID,
  ...rest
}: { label: string; error?: string; hint?: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <AppText variant="caption" color={colors.onMuted}>
        {label}
      </AppText>
      <TextInput
        {...rest}
        testID={testID}
        accessibilityLabel={label}
        accessibilityHint={hint}
        placeholderTextColor={colors.muted}
        style={[styles.input, error ? { borderColor: colors.danger } : null]}
      />
      {error ? (
        <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
          {error}
        </AppText>
      ) : hint ? (
        <AppText variant="caption" color={colors.muted}>
          {hint}
        </AppText>
      ) : null}
    </View>
  );
}

/* ========================================================================== *
 * Containers
 * ========================================================================== */

export function Card({
  children,
  style,
  onPress,
  accessibilityLabel,
  accessibilityState,
  testID,
}: {
  children: React.ReactNode;
  style?: ViewStyle;
  onPress?: () => void;
  accessibilityLabel?: string;
  /**
   * For the card-as-option pattern — a delivery address, a payment method.
   * Selection is shown with a border, which a screen reader cannot see, so it
   * has to be said as well.
   */
  accessibilityState?: { selected?: boolean; disabled?: boolean };
  testID?: string;
}) {
  if (onPress) {
    return (
      <Pressable
        testID={testID}
        onPress={onPress}
        accessibilityRole={accessibilityState?.selected === undefined ? 'button' : 'radio'}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        style={({ pressed }) => [styles.card, shadow, style, pressed && { opacity: 0.9 }]}
      >
        {children}
      </Pressable>
    );
  }

  return <View testID={testID} style={[styles.card, shadow, style]}>{children}</View>;
}

export function Badge({
  label,
  tone = 'neutral',
  testID,
}: {
  label: string;
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'sponsored';
  testID?: string;
}) {
  const tones = {
    neutral: { bg: colors.surfaceMuted, fg: colors.onMuted },
    success: { bg: colors.successSurface, fg: colors.success },
    warning: { bg: colors.warningSurface, fg: colors.warning },
    danger: { bg: colors.dangerSurface, fg: colors.danger },
    info: { bg: colors.infoSurface, fg: colors.info },
    sponsored: { bg: colors.sponsoredSurface, fg: colors.sponsored },
  };
  const t = tones[tone];

  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: t.bg }]}>
      <Text style={[typography.overline, { color: t.fg }]}>{label.toUpperCase()}</Text>
    </View>
  );
}

/* ========================================================================== *
 * The three states every list has
 * ========================================================================== */

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <View style={styles.centered} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={colors.primary} />
      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
        {label}
      </AppText>
    </View>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View style={styles.centered} accessibilityRole="summary">
      <AppText variant="heading" style={{ textAlign: 'center' }}>
        {title}
      </AppText>
      {description ? (
        <AppText
          variant="body"
          color={colors.muted}
          style={{ textAlign: 'center', marginTop: spacing.sm }}
        >
          {description}
        </AppText>
      ) : null}
      {actionLabel && onAction ? (
        <View style={{ marginTop: spacing.lg }}>
          <Button title={actionLabel} onPress={onAction} fullWidth={false} variant="secondary" />
        </View>
      ) : null}
    </View>
  );
}

/**
 * An error the user can act on.
 *
 * `onRetry` is shown only when retrying could actually help — the caller
 * decides from `ApiError.isRetryable`, because offering Retry on a 403 is
 * worse than offering nothing.
 */
export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  testID,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  testID?: string;
}) {
  return (
    <View testID={testID} style={styles.centered} accessibilityLiveRegion="polite">
      <AppText variant="heading" style={{ textAlign: 'center' }}>
        {title}
      </AppText>
      {message ? (
        <AppText
          variant="body"
          color={colors.muted}
          style={{ textAlign: 'center', marginTop: spacing.sm }}
        >
          {message}
        </AppText>
      ) : null}
      {onRetry ? (
        <View style={{ marginTop: spacing.lg }}>
          <Button title="Try again" onPress={onRetry} fullWidth={false} variant="secondary" />
        </View>
      ) : null}
    </View>
  );
}

export function Screen({
  children,
  scroll = false,
  style,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  style?: ViewStyle;
}) {
  if (scroll) {
    return (
      <ScrollView
        style={[styles.screen, style]}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    );
  }
  return <View style={[styles.screen, { padding: spacing.lg }, style]}>{children}</View>;
}

export function Divider() {
  return <View style={styles.divider} />;
}

export function Row({
  children,
  gap = spacing.sm,
  align = 'center',
  justify = 'flex-start',
  style,
}: {
  children: React.ReactNode;
  gap?: number;
  align?: ViewStyle['alignItems'];
  justify?: ViewStyle['justifyContent'];
  style?: ViewStyle;
}) {
  return (
    <View style={[{ flexDirection: 'row', alignItems: align, justifyContent: justify, gap }, style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  button: {
    minHeight: touchTarget,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  field: { gap: spacing.xs, marginBottom: spacing.md },
  input: {
    minHeight: touchTarget,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    fontSize: typography.body.fontSize,
    color: colors.ink,
    backgroundColor: colors.surface,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.sm,
    alignSelf: 'flex-start',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    minHeight: 180,
  },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: spacing.md },
});

export { colors, spacing, radius, typography, touchTarget } from './theme';
