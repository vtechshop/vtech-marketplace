import React from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { Stack } from 'expo-router';
import { Alert, AppText, Badge, Button, colors, radius, spacing } from '../../ui';
import type { ApiError } from '../../api/client';
import { asTone, attentionLabel } from '../../features/b2b/display';
import type { RfqProgress } from '../../features/b2b/types';

/**
 * The small, repeated pieces of the wholesale screens: where a request stands,
 * who has to move, a product's picture, a published term. Shared so the list,
 * the request page and the order page read the same signals the same way —
 * the phone's `features/b2b/rfq/RfqBits.jsx`.
 */

/** The message the server gave for one field, whether or not it is prefixed `body.`. */
export function fieldError(error: ApiError | null | undefined, field: string): string | undefined {
  return error?.fieldErrors?.find((entry) => entry.field.replace(/^body\./, '') === field)?.message;
}

/** The small, wide, uppercase line above a name or a figure. */
export function Overline({ children, color = colors.muted }: { children: React.ReactNode; color?: string }) {
  return (
    <AppText variant="overline" color={color} style={{ textTransform: 'uppercase' }}>
      {children}
    </AppText>
  );
}

/** A product's picture, small. Decorative: the name beside it is the label. */
export function Thumb({ src, size = 56 }: { src: string | null | undefined; size?: number }) {
  return (
    <View
      style={[styles.thumb, { width: size, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {src ? (
        <Image
          source={{ uri: src }}
          style={{ width: '100%', height: '100%' }}
          // The whole product, not a crop of it: this is for recognising it.
          contentFit="contain"
          transition={150}
          cachePolicy="memory-disk"
        />
      ) : null}
    </View>
  );
}

/** The stage, as a badge: "Quote received", "Counter-offer sent". The label is the server's. */
export function StageBadge({ progress, testID }: { progress: RfqProgress | null | undefined; testID?: string }) {
  if (!progress) return null;
  return <Badge label={progress.label} tone={asTone(progress.tone)} testID={testID} />;
}

/**
 * Who needs to act — in words, with a marker shaped differently for each case
 * so it never depends on colour alone: a filled dot when it is the reader's
 * move, a ring while they wait, a tick once it is over.
 */
export function AttentionPill({ progress }: { progress: RfqProgress | null | undefined }) {
  if (!progress) return null;
  const required = progress.attention === 'REQUIRED';
  const done = progress.attention === 'DONE';
  const foreground = required ? colors.onPrimary : done ? colors.muted : colors.inkSoft;

  return (
    <View
      style={[
        styles.pill,
        required && { backgroundColor: colors.primary, borderColor: colors.primary },
        done && { backgroundColor: colors.surfaceSunken, borderColor: colors.surfaceSunken },
      ]}
    >
      {done ? (
        <AppText variant="overline" color={foreground}>
          ✓
        </AppText>
      ) : (
        <View
          style={[
            styles.dot,
            required ? { backgroundColor: foreground } : { borderWidth: 2, borderColor: foreground },
          ]}
        />
      )}
      <AppText variant="overline" color={foreground} style={{ textTransform: 'uppercase' }}>
        {attentionLabel(progress)}
      </AppText>
    </View>
  );
}

/** The line under a request's header: what is needed, and from whom. Announced when it changes. */
export function AttentionBanner({ progress }: { progress: RfqProgress | null | undefined }) {
  if (!progress) return null;
  const required = progress.attention === 'REQUIRED';
  const done = progress.attention === 'DONE';

  return (
    <View
      accessibilityLiveRegion="polite"
      testID="rfq-attention"
      style={[
        styles.banner,
        required && { borderColor: colors.brandBorder, backgroundColor: colors.brandSurface },
        done && { backgroundColor: colors.surfaceMuted },
      ]}
    >
      <AttentionPill progress={progress} />
      <AppText variant={required ? 'smallStrong' : 'small'} color={required ? colors.ink : colors.inkSoft}>
        {progress.message}
      </AppText>
    </View>
  );
}

/** One published term. A term the supplier left blank reads "Not stated", never a guess. */
export function Fact({ label, value, wide = false }: { label: string; value: string | null | undefined; wide?: boolean }) {
  return (
    <View style={[styles.fact, wide && { width: '100%' }]}>
      <Overline>{label}</Overline>
      <AppText variant={value ? 'smallStrong' : 'small'} color={value ? colors.ink : colors.muted}>
        {value ?? 'Not stated'}
      </AppText>
    </View>
  );
}

/** A two-column grid of `Fact`s, ruled the way the website's term grid is. */
export function FactGrid({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[styles.factGrid, style]}>{children}</View>;
}

/** A label above its value, for a list of terms where the value can run long. */
export function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ gap: 2 }}>
      <Overline>{label}</Overline>
      <AppText variant="small">{value}</AppText>
    </View>
  );
}

/** Somebody's words, set apart. */
export function Quote({ children }: { children: string }) {
  return (
    <View style={styles.quote}>
      <AppText variant="small" color={colors.inkSoft}>
        {children}
      </AppText>
    </View>
  );
}

/** A section that failed to load, where it is — with Retry only when retrying could help. */
export function LoadError({
  title = 'Could not load this',
  error,
  onRetry,
}: {
  title?: string;
  error: ApiError | null | undefined;
  onRetry?: () => void;
}) {
  return (
    <Alert tone="danger" title={title}>
      <AppText variant="small" color={colors.inkSoft}>
        {error?.message ?? 'Something went wrong.'}
      </AppText>
      {onRetry && error?.isRetryable ? (
        <View style={{ marginTop: spacing.sm }}>
          <Button title="Try again" variant="secondary" size="sm" fullWidth={false} onPress={onRetry} />
        </View>
      ) : null}
    </Alert>
  );
}

/**
 * A form that takes the screen — the phone's version of the website's dialog
 * when the dialog has something to type into.
 *
 * A sheet anchored to the bottom edge is where the keyboard goes; a form given
 * the whole screen scrolls clear of it, as the address form does.
 */
export function FormScreen({ title, children, testID }: { title: string; children: React.ReactNode; testID?: string }) {
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title }} />
      <ScrollView
        testID={testID}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  thumb: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  banner: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  factGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: colors.surface,
  },
  fact: {
    width: '50%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  quote: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    borderLeftWidth: 3,
    borderLeftColor: colors.tradeBorder,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
});
