import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { SymbolView } from 'expo-symbols';
import {
  colors,
  controlCompact,
  fontFamilyFor,
  fonts,
  radius,
  spacing,
  shadow,
  touchTarget,
  typography,
} from './theme';

/**
 * ==========================================================================
 *  MOBILE COMPONENT LIBRARY
 * ==========================================================================
 *
 * THE WEBSITE'S COMPONENTS, FOR A HAND.
 *
 * Each of these is the phone's version of a component in
 * `client/src/components/ui` — Button, Input, Card, Badge, Alert, Modal,
 * Checkbox, Skeleton, PageHeader — drawn from the same tokens (`theme.ts`), so
 * a screen built from them looks like the marketplace without anybody having to
 * remember a colour.
 *
 * Every screen is built from these, so the rules below hold everywhere rather
 * than wherever somebody remembered them:
 *
 *   - nothing tappable is smaller than 44dp
 *   - every control has an accessibility role and label
 *   - loading, empty and error are FIRST-CLASS states with real components,
 *     not a spinner someone added later
 *   - a disabled control looks disabled and announces itself as disabled
 *
 * A screen that needs a colour, a radius or a font size these do not offer is
 * a reason to add it HERE, once — not to write one inline.
 */

/* ========================================================================== *
 * Text
 * ========================================================================== */

type TextVariant = keyof typeof typography;

/** The variants set in the heading typeface. */
const DISPLAY_VARIANTS = new Set<TextVariant>(['display', 'title', 'heading']);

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
  // A weight is a FILE here, not a number: a caller that asks for a heavier or
  // lighter weight than the variant's gets the cut of the typeface that is that
  // weight. A caller that names a typeface itself is left alone.
  const flat = StyleSheet.flatten([typography[variant], style]) as TextStyle;
  const named = (StyleSheet.flatten(style) as TextStyle | undefined)?.fontFamily;
  const fontFamily =
    named ?? fontFamilyFor(DISPLAY_VARIANTS.has(variant) ? 'display' : 'sans', flat.fontWeight);

  return (
    <Text {...rest} style={[typography[variant], { color }, style, { fontFamily }]}>
      {children}
    </Text>
  );
}

/**
 * The words for a value the server sends in capitals.
 *
 * An order is `PAYMENT_PENDING` and an account is `B2B_BUYER`; the website
 * shows "Payment Pending" (`features/orders/orderStatus.js`). This is that same
 * rule, so the two say the same thing about the same order.
 */
export function humanise(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** `constants/roles.js` `ROLE_LABELS` — what the website calls each kind of account. */
const ROLE_LABELS: Record<string, string> = {
  CUSTOMER: 'Customer',
  B2B_BUYER: 'Business buyer',
  VENDOR: 'Vendor',
  AFFILIATE: 'Affiliate',
  ADMIN: 'Administrator',
};

export const roleLabel = (role: string) => ROLE_LABELS[role] ?? humanise(role);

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
  size = 'md',
  accessibilityHint,
  testID,
  tint,
  rounded,
}: {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  /**
   * `sm` is for a button inside something narrow — a product card in a two-column
   * grid. Still a comfortable 44 high, but with less padding and one line of
   * smaller text that shrinks rather than wraps. `md` is every other button.
   */
  size?: 'md' | 'sm';
  accessibilityHint?: string;
  testID?: string;
  /**
   * SaaS S6b. A store's own colours for this button (its brand, the deeper
   * shade when pressed, the text the server checked is readable on it), and
   * its corners. Only a store's screens pass them; everywhere else the
   * marketplace's look is kept.
   */
  tint?: { bg: string; pressed: string; fg: string };
  rounded?: number;
}) {
  // A loading button is disabled. Otherwise a double tap submits twice, which
  // on a checkout screen means two orders.
  const isDisabled = disabled || loading;

  // `buttonStyles.js`: brand-600 on white for the main action; a white button
  // with a strong border for the second one; nothing but text for the third.
  const palette: Record<ButtonVariant, { bg: string; pressed: string; fg: string; border?: string }> = {
    primary: { bg: colors.primary, pressed: colors.primaryPressed, fg: colors.onPrimary },
    secondary: {
      bg: colors.surface,
      pressed: colors.surfaceMuted,
      fg: colors.ink,
      border: colors.borderStrong,
    },
    ghost: { bg: 'transparent', pressed: colors.surfaceSunken, fg: colors.ink },
    danger: { bg: colors.danger, pressed: colors.danger, fg: colors.onPrimary },
  };
  const tone = tint ? { ...palette[variant], ...tint } : palette[variant];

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
          backgroundColor: pressed ? tone.pressed : tone.bg,
          borderColor: tone.border ?? 'transparent',
          borderWidth: tone.border ? 1 : 0,
          // The web dims a disabled button to 60%.
          opacity: isDisabled ? 0.6 : 1,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
          paddingHorizontal: size === 'sm' ? spacing.sm : fullWidth ? spacing.lg : spacing.xl,
        },
        size === 'sm' && { minHeight: controlCompact },
        rounded !== undefined && { borderRadius: rounded },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={tone.fg} />
      ) : (
        <Text
          style={[
            typography.bodyStrong,
            { color: tone.fg },
            size === 'sm' && { fontSize: 14, lineHeight: 20 },
          ]}
          numberOfLines={size === 'sm' ? 1 : undefined}
          adjustsFontSizeToFit={size === 'sm'}
          minimumFontScale={0.85}
        >
          {title}
        </Text>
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
  inputRef,
  trailing,
  leading,
  compact = false,
  ...rest
}: {
  label: string;
  error?: string;
  hint?: string;
  /** The field itself, for a screen that needs to put the cursor in it. */
  inputRef?: React.Ref<TextInput>;
  /** A control at the field's right edge, inside its frame — the website's `trailing`. */
  trailing?: React.ReactNode;
  /** A glyph at the field's left edge, inside its frame (a search field's lens). */
  leading?: React.ReactNode;
  /**
   * A toolbar field: shorter, tinted, and with its label said to a screen
   * reader instead of drawn — for a field whose purpose the screen already
   * states (Search, under a header that says "Search"). Off by default.
   */
  compact?: boolean;
} & TextInputProps) {
  const [focused, setFocused] = useState(false);

  return (
    <View style={[styles.field, compact && styles.fieldCompact]}>
      {/* The web's label: small, semibold, in ink. */}
      {compact ? null : <AppText variant="smallStrong">{label}</AppText>}
      <View>
      <TextInput
        {...rest}
        ref={inputRef}
        testID={testID}
        accessibilityLabel={label}
        accessibilityHint={hint}
        placeholderTextColor={colors.muted}
        onFocus={(event) => {
          setFocused(true);
          rest.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          rest.onBlur?.(event);
        }}
        style={[
          styles.input,
          focused ? { borderColor: colors.primary } : null,
          error ? { borderColor: colors.danger } : null,
          rest.editable === false ? { backgroundColor: colors.surfaceMuted, color: colors.muted } : null,
          rest.multiline ? { minHeight: 96, paddingTop: spacing.md, textAlignVertical: 'top' } : null,
          // Room for the control, so typed text never runs underneath it.
          trailing ? { paddingRight: touchTarget } : null,
          compact ? styles.inputCompact : null,
          compact && focused ? { borderColor: colors.primary, backgroundColor: colors.surface } : null,
          leading ? { paddingLeft: LEADING_WIDTH } : null,
        ]}
      />
      {leading ? (
        <View
          style={[styles.leading, compact && { height: controlCompact }]}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {leading}
        </View>
      ) : null}
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      </View>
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

/**
 * A password field with a way to see what was typed —
 * `components/ui/PasswordInput.jsx`.
 *
 * HIDDEN UNTIL ASKED. The field starts concealed, every time it is drawn, and
 * the control beside it shows or hides it: "Show password" / "Hide password",
 * the website's own words. Showing it changes only how the characters are
 * drawn. The value is the caller's — it is not kept, copied or logged here —
 * and everything else about the field (its label, its error, its validation,
 * what the keyboard and the password manager are told about it) is passed
 * straight through to the ordinary input.
 *
 * Each field has its own control: revealing one does not reveal another.
 */
export function PasswordInput({
  label = 'Password',
  testID,
  ...rest
}: Omit<React.ComponentProps<typeof Input>, 'secureTextEntry' | 'trailing' | 'label'> & { label?: string }) {
  const [revealed, setRevealed] = useState(false);

  return (
    <Input
      {...rest}
      label={label}
      testID={testID}
      secureTextEntry={!revealed}
      trailing={
        <Pressable
          onPress={() => setRevealed((current) => !current)}
          accessibilityRole="button"
          accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
          accessibilityHint={`For the field “${label}”`}
          accessibilityState={{ selected: revealed }}
          hitSlop={4}
          style={({ pressed }) => [styles.reveal, pressed && { backgroundColor: colors.surfaceMuted }]}
          testID={testID ? `${testID}-reveal` : undefined}
        >
          <SymbolView
            name={
              revealed
                ? { ios: 'eye.slash', android: 'visibility_off', web: 'visibility_off' }
                : { ios: 'eye', android: 'visibility', web: 'visibility' }
            }
            size={22}
            tintColor={colors.muted}
            fallback={
              <AppText variant="caption" color={colors.muted}>
                {revealed ? 'Hide' : 'Show'}
              </AppText>
            }
          />
        </Pressable>
      }
    />
  );
}

/* ========================================================================== *
 * The keyboard
 * ========================================================================== */

/**
 * A screen (or a sheet) whose content stays above the keyboard.
 *
 * WHY THIS EXISTS. Every form in the app used the platform's own
 * keyboard-avoiding view switched on for iOS only, on the understanding that
 * Android shrinks the window by itself. Current Android, drawing edge to edge,
 * does not always — and then the keyboard sits on top of the last fields and
 * the button under them. This is the one place that is dealt with.
 *
 * HOW IT IS RIGHT IN BOTH CASES. It pads its content by how far the keyboard
 * OVERLAPS it, measured: where this view really is on the screen, how tall it
 * is, and where the keyboard's top edge is. So:
 *   - where the system has already shrunk the window, the view ends where the
 *     keyboard begins, the overlap is nothing, and no space is added;
 *   - where it has not, the content is lifted by exactly what is covered.
 * No blank band is left when the keyboard is closed, and nothing is added
 * twice.
 *
 * The view's place on the screen is MEASURED (a header above it, a tab bar
 * below it, a sheet in a window of its own) rather than assumed, which is what
 * the platform's view needs to be told and does not find out for itself.
 *
 * `style` is the outer frame (give it the screen's `flex: 1` and background);
 * `contentStyle` lays out what is inside.
 */
export function KeyboardScreen({
  children,
  style,
  contentStyle,
  testID,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const frame = React.useRef<View>(null);
  // How far down the screen this view starts — what a header above it takes up.
  const [top, setTop] = useState(0);

  const measure = () => {
    frame.current?.measureInWindow((_x, y) => {
      if (Number.isFinite(y)) setTop((current) => (Math.abs(current - y) > 0.5 ? y : current));
    });
  };

  return (
    <View ref={frame} style={style} onLayout={measure} testID={testID}>
      <KeyboardAvoidingView
        style={[{ flex: 1 }, contentStyle]}
        // "padding" on both platforms: the amount is the measured overlap, so
        // it is nothing wherever the window has already been resized.
        behavior="padding"
        keyboardVerticalOffset={top}
      >
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

/** The safe area, or none when nothing provides one (a component drawn on its own). */
function useInsets() {
  return React.useContext(SafeAreaInsetsContext) ?? NO_INSETS;
}

/* ========================================================================== *
 * Containers
 * ========================================================================== */

export function Card({
  children,
  style,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  testID,
}: {
  children: React.ReactNode;
  style?: ViewStyle;
  onPress?: () => void;
  accessibilityLabel?: string;
  /** Said after the label: something worth knowing that is not the card's name. */
  accessibilityHint?: string;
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
        accessibilityHint={accessibilityHint}
        accessibilityState={accessibilityState}
        style={({ pressed }) => [styles.card, shadow, style, pressed && { opacity: 0.9 }]}
      >
        {children}
      </Pressable>
    );
  }

  return <View testID={testID} style={[styles.card, shadow, style]}>{children}</View>;
}

type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info' | 'accent' | 'sponsored';

/**
 * The web's badge: a tint of its colour, a slightly stronger border of the
 * same, and the label in sentence case.
 *
 * A label that arrives in the server's capitals — a status, a role — is put
 * into words (`humanise`), as the website does. Anything else is shown as it
 * was written.
 */
export function Badge({
  label,
  tone = 'neutral',
  testID,
  tint,
}: {
  label: string;
  tone?: BadgeTone;
  testID?: string;
  /** SaaS S6b. A store's own colours (its accent, and the text checked readable on it). */
  tint?: { bg: string; fg: string };
}) {
  const tones: Record<BadgeTone, { bg: string; fg: string; border: string }> = {
    neutral: { bg: colors.surfaceSunken, fg: colors.muted, border: colors.border },
    brand: { bg: colors.brandSurface, fg: colors.primaryDeep, border: colors.brandBorder },
    success: { bg: colors.successSurface, fg: colors.success, border: colors.successBorder },
    warning: { bg: colors.warningSurface, fg: colors.warning, border: colors.warningBorder },
    danger: { bg: colors.dangerSurface, fg: colors.danger, border: colors.dangerBorder },
    info: { bg: colors.infoSurface, fg: colors.info, border: colors.infoBorder },
    // The discount chip: solid amber with ink on it, as on the website's card.
    accent: { bg: colors.accent, fg: colors.onAccent, border: colors.accent },
    sponsored: { bg: colors.sponsoredSurface, fg: colors.sponsored, border: colors.sponsoredBorder },
  };
  const t = tint ? { ...tint, border: tint.bg } : tones[tone];

  const shouting = /[A-Z]/.test(label) && label === label.toUpperCase();

  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: t.bg, borderColor: t.border }]}>
      <Text style={[styles.badgeText, { color: t.fg }]}>{shouting ? humanise(label) : label}</Text>
    </View>
  );
}

/* ========================================================================== *
 * Alert — `components/ui/Alert.jsx`
 * ========================================================================== */

type AlertTone = 'info' | 'success' | 'warning' | 'danger';

/**
 * Something the person should read before carrying on.
 *
 * In the page, where it applies — not a toast that has gone by the time it is
 * looked at. A danger alert is announced to a screen reader as it appears.
 */
export function Alert({
  tone = 'info',
  title,
  children,
  testID,
}: {
  tone?: AlertTone;
  title?: string;
  children?: React.ReactNode;
  testID?: string;
}) {
  const tones: Record<AlertTone, { bg: string; fg: string; border: string }> = {
    info: { bg: colors.infoSurface, fg: colors.info, border: colors.infoBorder },
    success: { bg: colors.successSurface, fg: colors.success, border: colors.successBorder },
    warning: { bg: colors.warningSurface, fg: colors.warning, border: colors.warningBorder },
    danger: { bg: colors.dangerSurface, fg: colors.danger, border: colors.dangerBorder },
  };
  const t = tones[tone];

  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion={tone === 'danger' ? 'assertive' : 'polite'}
      style={[styles.alert, { backgroundColor: t.bg, borderColor: t.border }]}
    >
      {title ? (
        <AppText variant="smallStrong" color={t.fg}>
          {title}
        </AppText>
      ) : null}
      {typeof children === 'string' ? (
        <AppText variant="small" color={colors.inkSoft}>
          {children}
        </AppText>
      ) : (
        children
      )}
    </View>
  );
}

/* ========================================================================== *
 * Dialogs — `components/ui/Modal.jsx`
 * ========================================================================== */

/**
 * A sheet that rises from the bottom of the screen.
 *
 * The phone's version of the website's modal: the same job — one thing to deal
 * with before going back — placed where a thumb reaches. Closing it by the back
 * button or by tapping outside is always possible.
 */
export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  testID,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  testID?: string;
}) {
  const insets = useInsets();

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      {/*
        The sheet sits on the keyboard, not under it: with a field in it focused
        (a price in the filters) the whole sheet rises, its body scrolls in what
        room is left, and its footer — the button that applies it — stays in
        view. It also keeps clear of the status bar above and the system's
        gesture area below.
      */}
      <KeyboardScreen
        style={styles.scrimFrame}
        contentStyle={[styles.scrimContent, { paddingTop: insets.top }]}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
        <View
          style={[styles.sheet, { paddingBottom: Math.max(spacing.xl, insets.bottom + spacing.md) }]}
          testID={testID}
          accessibilityViewIsModal
        >
          <Row justify="space-between" style={{ marginBottom: spacing.md }}>
            <AppText variant="heading" accessibilityRole="header" style={{ flex: 1 }}>
              {title}
            </AppText>
            <Pressable
              onPress={onClose}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={`Close ${title}`}
            >
              <AppText variant="smallStrong" color={colors.muted}>
                Close
              </AppText>
            </Pressable>
          </Row>
          {/* Shrinks to the room there is, and scrolls within it. */}
          <ScrollView
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            style={{ flexGrow: 0, flexShrink: 1 }}
            testID={testID ? `${testID}-body` : undefined}
          >
            {children}
          </ScrollView>
          {footer ? (
            <View style={styles.sheetFooter} testID={testID ? `${testID}-footer` : undefined}>
              {footer}
            </View>
          ) : null}
        </View>
      </KeyboardScreen>
    </Modal>
  );
}

/**
 * "Are you sure?" — for the things that cannot be taken back.
 *
 * Cancelling an order, removing an address. The website asks before each of
 * these; a phone, where a tap lands a few millimetres off, has more reason to.
 * The dangerous choice is never the one that is easiest to hit by accident.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  loading = false,
  onConfirm,
  onCancel,
  testID,
  children,
}: {
  open: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testID?: string;
  /** Shown under the message — e.g. the server's refusal, so the dialog can stay open on it. */
  children?: React.ReactNode;
}) {
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <View style={[styles.scrim, { justifyContent: 'center', padding: spacing.xl }]}>
        <View style={styles.dialog} testID={testID} accessibilityViewIsModal accessibilityRole="alert">
          <AppText variant="heading" accessibilityRole="header">
            {title}
          </AppText>
          {message ? (
            <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.sm }}>
              {message}
            </AppText>
          ) : null}
          {children ? <View style={{ marginTop: spacing.md }}>{children}</View> : null}
          <View style={{ gap: spacing.sm, marginTop: spacing.lg }}>
            <Button
              title={confirmLabel}
              variant={destructive ? 'danger' : 'primary'}
              onPress={onConfirm}
              loading={loading}
              testID={testID ? `${testID}-confirm` : undefined}
            />
            <Button
              title={cancelLabel}
              variant="secondary"
              onPress={onCancel}
              disabled={loading}
              testID={testID ? `${testID}-cancel` : undefined}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/* ========================================================================== *
 * Choices — `components/ui/Checkbox.jsx`, and the web's <select>
 * ========================================================================== */

export function Checkbox({
  label,
  description,
  checked,
  onChange,
  disabled = false,
  testID,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={() => onChange(!checked)}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      style={[styles.choiceRow, disabled && { opacity: 0.6 }]}
    >
      <View style={[styles.box, checked && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
        {checked ? <Text style={styles.tick}>✓</Text> : null}
      </View>
      <View style={{ flex: 1 }}>
        <AppText variant="small">{label}</AppText>
        {description ? (
          <AppText variant="caption" color={colors.muted}>
            {description}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  /** A second line under the label — a count, a note. */
  detail?: string;
}

/**
 * Pick one of several.
 *
 * The website uses a `<select>`. A phone has no good native equivalent that
 * looks the same on both platforms, so this is a field that opens a sheet of
 * options — the same choice, made with a thumb.
 */
export function Select({
  label,
  value,
  options,
  onChange,
  placeholder = 'Choose…',
  testID,
  compact = false,
  icon,
  error,
  hint,
  disabled = false,
}: {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  testID?: string;
  /** A problem with the choice: a red frame and the message under it, as Input shows. */
  error?: string;
  /** A line under the field when there is no error. */
  hint?: string;
  /** Shown, but cannot be opened (e.g. a State list before a country is chosen). */
  disabled?: boolean;
  /**
   * A toolbar control: one short line — the label small, the choice beside it —
   * instead of a label above a full-height field. The same list opens, and the
   * same thing is said to a screen reader. Off by default.
   */
  compact?: boolean;
  /** A glyph before the label, in the compact form. */
  icon?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);

  return (
    <View style={[styles.field, compact && styles.fieldCompact]}>
      {compact ? null : <AppText variant="smallStrong">{label}</AppText>}
      <Pressable
        testID={testID}
        onPress={() => setOpen(true)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current?.label ?? placeholder}`}
        accessibilityHint={error ?? hint ?? 'Opens the list of choices'}
        accessibilityState={{ disabled }}
        style={({ pressed }) => [
          styles.input,
          styles.selectField,
          compact && styles.selectCompact,
          compact && pressed && { backgroundColor: colors.surfaceMuted },
          error ? { borderColor: colors.danger } : null,
          disabled ? { backgroundColor: colors.surfaceMuted } : null,
        ]}
      >
        {compact ? (
          <>
            {icon ? (
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {icon}
              </View>
            ) : null}
            <AppText variant="small" color={colors.muted} numberOfLines={1}>
              {label}
            </AppText>
            <AppText
              variant="smallStrong"
              color={current ? colors.ink : colors.muted}
              numberOfLines={1}
              style={{ flex: 1 }}
            >
              {current?.label ?? placeholder}
            </AppText>
            <AppText variant="small" color={colors.muted}>
              ▾
            </AppText>
          </>
        ) : (
          <>
            <AppText variant="body" color={current ? colors.ink : colors.muted} numberOfLines={1} style={{ flex: 1 }}>
              {current?.label ?? placeholder}
            </AppText>
            <AppText variant="body" color={colors.muted}>
              ▾
            </AppText>
          </>
        )}
      </Pressable>
      {error ? (
        <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
          {error}
        </AppText>
      ) : hint ? (
        <AppText variant="caption" color={colors.muted}>
          {hint}
        </AppText>
      ) : null}

      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value || '__none'}
              testID={testID ? `${testID}-option-${option.value || 'none'}` : undefined}
              onPress={() => {
                onChange(option.value);
                setOpen(false);
              }}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ selected }}
              style={[styles.option, selected && { backgroundColor: colors.brandSurface }]}
            >
              <View style={{ flex: 1 }}>
                <AppText variant={selected ? 'bodyStrong' : 'body'} color={selected ? colors.primaryDeep : colors.ink}>
                  {option.label}
                </AppText>
                {option.detail ? (
                  <AppText variant="caption" color={colors.muted}>
                    {option.detail}
                  </AppText>
                ) : null}
              </View>
              {selected ? (
                <AppText variant="bodyStrong" color={colors.primary}>
                  ✓
                </AppText>
              ) : null}
            </Pressable>
          );
        })}
      </Sheet>
    </View>
  );
}

/** A small, tappable filter or choice. Selected is the brand tint, as on the website. */
export function Chip({
  label,
  selected = false,
  onPress,
  accessibilityLabel,
  testID,
  compact = false,
  tint,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
  /**
   * SaaS S6a. The fill of a selected COMPACT chip, instead of the brand colour:
   * a store's own brand colour on its store page. White text sits on it, so it
   * must be one the server has checked for contrast (a store theme's brand).
   */
  tint?: string;
  /**
   * Shorter (34), its reach taken up and down so the target is still 48 tall —
   * and only 4 to each side, as before, so neighbours 8 apart never overlap.
   * The selected one is filled in the brand colour, to stand out in a long
   * row. Off by default.
   */
  compact?: boolean;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={!onPress}
      // 40 tall, and 4 more each way: a 48-point target. Chips sit 8 apart, so
      // two neighbours' reach meets and never overlaps — a tap between them
      // belongs to exactly one.
      hitSlop={compact ? CHIP_COMPACT_HIT_SLOP : CHIP_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected }}
      style={[
        styles.chip,
        compact && styles.chipCompact,
        selected && !compact && { backgroundColor: colors.brandSurface, borderColor: colors.brandBorder },
        selected && compact && { backgroundColor: tint ?? colors.primary, borderColor: tint ?? colors.primary },
      ]}
    >
      <AppText
        variant={compact && !selected ? 'small' : 'smallStrong'}
        color={selected ? (compact ? colors.onPrimary : colors.primaryDeep) : colors.inkSoft}
        numberOfLines={1}
      >
        {label}
      </AppText>
    </Pressable>
  );
}

/** A chip's own height, and how far its touch reaches beyond it. Together: 48. */
export const CHIP_HEIGHT = 40;
export const CHIP_HIT_SLOP = 4;
/** The compact chip: 34 high, reaching 7 above and below — 48 again. */
export const CHIP_COMPACT_HEIGHT = 34;
export const CHIP_COMPACT_HIT_SLOP = { top: 7, bottom: 7, left: 4, right: 4 };
/** Room at a field's left edge for a leading glyph. */
const LEADING_WIDTH = 40;

/* ========================================================================== *
 * Headings — `components/ui/PageHeader.jsx`
 * ========================================================================== */

/** The top of a screen: what it is, a line about it, and its main action. */
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <View style={{ gap: spacing.xs }}>
      <Row justify="space-between" align="flex-start">
        <AppText variant="display" accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </AppText>
        {action}
      </Row>
      {description ? (
        <AppText variant="small" color={colors.muted}>
          {description}
        </AppText>
      ) : null}
    </View>
  );
}

/** The top of a section within a screen, with the way to see all of it. */
export function SectionHeader({
  title,
  description,
  actionLabel,
  onAction,
  testID,
}: {
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}) {
  return (
    <View style={{ gap: 2 }}>
      <Row justify="space-between" align="flex-end">
        <AppText variant="title" accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </AppText>
        {actionLabel && onAction ? (
          <Pressable
            testID={testID}
            onPress={onAction}
            hitSlop={12}
            accessibilityRole="link"
            accessibilityLabel={`${actionLabel}: ${title}`}
          >
            <AppText variant="smallStrong" color={colors.primary}>
              {actionLabel}
            </AppText>
          </Pressable>
        ) : null}
      </Row>
      {description ? (
        <AppText variant="small" color={colors.muted}>
          {description}
        </AppText>
      ) : null}
    </View>
  );
}

/* ========================================================================== *
 * The states every list has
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

/**
 * The shape of what is coming — `components/ui/Skeleton.jsx`.
 *
 * A grey block where a line, a picture or a card will be, breathing gently, so
 * a screen that is loading already has its layout and does not jump when the
 * content lands.
 */
export function Skeleton({
  width = '100%',
  height = 16,
  rounded = radius.sm,
  style,
}: {
  width?: number | `${number}%`;
  height?: number;
  rounded?: number;
  style?: ViewStyle;
}) {
  // Made once and kept: an animated value is state, not something to rebuild each render.
  const [pulse] = useState(() => new Animated.Value(0.55));

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        { width, height, borderRadius: rounded, backgroundColor: colors.surfaceSunken, opacity: pulse },
        style,
      ]}
    />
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
          variant="small"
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

/** Did the server answer "signed in, but not allowed" — a 403? */
export function isAccessDenied(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 403;
}

/**
 * "Access denied" — the website's `pages/Forbidden.jsx`, word for word.
 *
 * ONE state for every screen an account may not see, whichever part of the app
 * it is in: what happened, who to ask, and a way out — to the account's own
 * hub, which is this app's dashboard. No "Try again": asking again is not what
 * a refusal needs.
 *
 * It is what is SHOWN. It is drawn because the account does not hold a
 * permission, or because the server refused; either way the server decided,
 * and decides again on every request. `reason` is the server's own sentence
 * when it gave one ("This account has been suspended").
 */
export function AccessDenied({ reason, testID = 'access-denied' }: { reason?: string; testID?: string }) {
  // The design system is loaded by everything, including code that never
  // navigates; the router is fetched only when this button is pressed.
  const toDashboard = () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { router } = require('expo-router') as typeof import('expo-router');
    router.replace('/(tabs)/profile');
  };

  return (
    <View testID={testID} style={styles.centered} accessibilityLiveRegion="polite">
      <AppText variant="display" color={colors.primary} style={{ textAlign: 'center' }}>
        403
      </AppText>
      <AppText variant="title" accessibilityRole="header" style={{ textAlign: 'center', marginTop: spacing.sm }}>
        Access denied
      </AppText>
      <AppText variant="small" color={colors.muted} style={{ textAlign: 'center', marginTop: spacing.sm }}>
        Your account does not have permission to view this page. If you think that is wrong, contact an
        administrator.
      </AppText>
      {reason ? (
        <AppText
          variant="caption"
          color={colors.muted}
          style={{ textAlign: 'center', marginTop: spacing.sm }}
          testID={`${testID}-reason`}
        >
          {reason}
        </AppText>
      ) : null}
      <View style={{ marginTop: spacing.lg }}>
        <Button
          title="Back to dashboard"
          variant="secondary"
          fullWidth={false}
          onPress={toDashboard}
          testID={`${testID}-back`}
        />
      </View>
    </View>
  );
}

/**
 * An error the user can act on.
 *
 * `onRetry` is shown only when retrying could actually help — the caller
 * decides from `ApiError.isRetryable`, because offering Retry on a 403 is
 * worse than offering nothing.
 *
 * Given the `error` itself, a refusal (403) is shown as what it is — "Access
 * denied" — instead of as something that failed to load.
 */
export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  error,
  testID,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  error?: unknown;
  testID?: string;
}) {
  if (isAccessDenied(error)) {
    return <AccessDenied reason={(error as { message?: string }).message} testID={testID} />;
  }

  return (
    <View testID={testID} style={styles.centered} accessibilityLiveRegion="polite">
      <AppText variant="heading" style={{ textAlign: 'center' }}>
        {title}
      </AppText>
      {message ? (
        <AppText
          variant="small"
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

/** One line of a summary: what it is, and its value, at opposite edges. */
export function SummaryRow({
  label,
  value,
  strong = false,
  testID,
}: {
  label: string;
  value: string;
  strong?: boolean;
  testID?: string;
}) {
  return (
    <Row justify="space-between" align="flex-start" style={{ paddingVertical: 2 }}>
      <AppText variant={strong ? 'bodyStrong' : 'small'} color={strong ? colors.ink : colors.muted}>
        {label}
      </AppText>
      <AppText
        variant={strong ? 'bodyStrong' : 'small'}
        testID={testID}
        style={{ flexShrink: 1, textAlign: 'right', fontVariant: ['tabular-nums'] }}
      >
        {value}
      </AppText>
    </Row>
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
  field: { gap: 6, marginBottom: spacing.md },
  fieldCompact: { marginBottom: 0 },
  inputCompact: {
    minHeight: controlCompact,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
    fontSize: typography.small.fontSize,
  },
  leading: {
    position: 'absolute',
    top: 0,
    left: 0,
    height: touchTarget,
    width: LEADING_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectCompact: {
    minHeight: controlCompact,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    gap: 6,
  },
  input: {
    minHeight: touchTarget,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    fontSize: typography.body.fontSize,
    fontFamily: fonts.sans,
    color: colors.ink,
    backgroundColor: colors.surface,
  },
  selectField: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  badgeText: { fontSize: 12, lineHeight: 18, fontWeight: '600', fontFamily: fonts.sansSemibold },
  alert: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.xs,
  },
  scrim: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.lg,
    paddingBottom: spacing.xl,
    maxHeight: '85%',
    // With the keyboard up there is less room than that: give way rather than
    // run off the top of the screen.
    flexShrink: 1,
  },
  scrimFrame: { flex: 1, backgroundColor: colors.scrim },
  scrimContent: { justifyContent: 'flex-end' },
  // A control inside a field's frame, at its right edge.
  trailing: {
    position: 'absolute',
    top: 0,
    right: 0,
    height: touchTarget,
    width: touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reveal: {
    width: controlCompact,
    height: controlCompact,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetFooter: { gap: spacing.sm, marginTop: spacing.lg },
  dialog: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.xl,
  },
  choiceRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    minHeight: controlCompact,
    paddingVertical: spacing.sm,
  },
  box: {
    width: 22,
    height: 22,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  tick: { color: colors.onPrimary, fontSize: 14, lineHeight: 16, fontWeight: '700' },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: touchTarget,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  chipCompact: { minHeight: CHIP_COMPACT_HEIGHT, paddingHorizontal: 12 },
  chip: {
    minHeight: CHIP_HEIGHT,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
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

export {
  colors,
  spacing,
  radius,
  typography,
  touchTarget,
  controlCompact,
  fonts,
  fontFamilyFor,
} from './theme';
