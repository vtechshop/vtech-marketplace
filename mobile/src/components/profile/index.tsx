import React from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { AppText, Badge, Skeleton, colors, radius, spacing } from '../../ui';
import type { SessionUser } from '../../auth/session';
import { accountTypeLabel, accountTypeOf } from '../../lib/accountType';

/**
 * ==========================================================================
 *  PROFILE'S BUILDING BLOCKS
 * ==========================================================================
 *
 * The pieces the role-aware Profile is made of: who is signed in, a card per
 * workspace, small figures, a grid of ways in, and plain lists. They draw;
 * they fetch nothing and decide nothing — what to show, and to whom, is the
 * screen's and the server's.
 */

/* ------------------------------------------------------------------ icons */

const ICONS = {
  seller: { ios: 'storefront', android: 'storefront' },
  tag: { ios: 'tag', android: 'sell' },
  orders: { ios: 'list.bullet.rectangle', android: 'receipt_long' },
  dispute: { ios: 'exclamationmark.bubble', android: 'report' },
  ads: { ios: 'megaphone', android: 'campaign' },
  inventory: { ios: 'shippingbox', android: 'inventory_2' },
  bank: { ios: 'building.columns', android: 'account_balance' },
  wallet: { ios: 'creditcard', android: 'account_balance_wallet' },
  quote: { ios: 'doc.text', android: 'request_quote' },
  compare: { ios: 'arrow.left.arrow.right', android: 'compare_arrows' },
  truck: { ios: 'truck.box', android: 'local_shipping' },
  chat: { ios: 'bubble.left.and.bubble.right', android: 'forum' },
  grid: { ios: 'square.grid.2x2', android: 'grid_view' },
  percent: { ios: 'percent', android: 'percent' },
  add: { ios: 'plus', android: 'add' },
  person: { ios: 'person', android: 'person' },
  lock: { ios: 'lock', android: 'lock' },
  pin: { ios: 'mappin.and.ellipse', android: 'location_on' },
  bell: { ios: 'bell', android: 'notifications' },
  tune: { ios: 'slider.horizontal.3', android: 'tune' },
  help: { ios: 'questionmark.circle', android: 'help' },
  heart: { ios: 'heart', android: 'favorite' },
  cart: { ios: 'cart', android: 'shopping_cart' },
  box: { ios: 'shippingbox', android: 'package_2' },
  refresh: { ios: 'arrow.clockwise', android: 'refresh' },
  chevron: { ios: 'chevron.right', android: 'chevron_right' },
  expand: { ios: 'chevron.down', android: 'expand_more' },
  collapse: { ios: 'chevron.up', android: 'expand_less' },
  copy: { ios: 'doc.on.doc', android: 'content_copy' },
  share: { ios: 'square.and.arrow.up', android: 'share' },
  users: { ios: 'person.2', android: 'group' },
  settings: { ios: 'gearshape', android: 'settings' },
  warning: { ios: 'exclamationmark.triangle', android: 'warning' },
} as const;

export type IconName = keyof typeof ICONS;

/** A glyph, hidden from a screen reader: the words beside it say what it is. */
export function ProfileIcon({ name, size = 20, color = colors.inkSoft }: { name: IconName; size?: number; color?: string }) {
  const icon = ICONS[name];
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SymbolView
        name={{ ios: icon.ios, android: icon.android, web: icon.android } as never}
        size={size}
        tintColor={color}
        fallback={<View style={{ width: size, height: size }} />}
      />
    </View>
  );
}

/* ------------------------------------------------------------------ titles */

/** A section's heading, with the way to see all of it when there is one. */
export function SectionTitle({
  title,
  actionLabel,
  onAction,
  right,
  testID,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  right?: React.ReactNode;
  testID?: string;
}) {
  return (
    <View style={styles.sectionTitle}>
      <AppText variant="heading" accessibilityRole="header" style={{ flex: 1 }}>
        {title}
      </AppText>
      {right}
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          hitSlop={12}
          accessibilityRole="link"
          accessibilityLabel={actionLabel}
          testID={testID}
          style={styles.sectionAction}
        >
          <AppText variant="smallStrong" color={colors.primary}>
            {actionLabel}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

/* ------------------------------------------------------------------ figures */

/**
 * One figure: what it counts, the number, and a line under it. A figure still
 * being counted shows a placeholder, never a zero; one that failed says so.
 */
export function StatTile({
  label,
  value,
  detail,
  emphasis = 'normal',
  pending = false,
  failed = false,
  onPress,
  testID,
  style,
}: {
  label: string;
  value: string | number | null | undefined;
  detail?: string;
  emphasis?: 'normal' | 'warning';
  pending?: boolean;
  failed?: boolean;
  onPress?: () => void;
  testID?: string;
  style?: ViewStyle;
}) {
  const shown = failed ? '—' : value == null ? '0' : String(value);
  const body = (
    <>
      <AppText variant="overline" color={colors.muted} numberOfLines={1} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      {pending ? (
        <Skeleton width={40} height={24} style={{ marginVertical: 2 }} />
      ) : (
        <AppText
          variant="title"
          color={emphasis === 'warning' && !failed && shown !== '0' ? colors.warning : colors.ink}
          style={styles.statValue}
          testID={testID ? `${testID}-value` : undefined}
        >
          {shown}
        </AppText>
      )}
      {detail ? (
        <AppText variant="caption" color={colors.muted} numberOfLines={1}>
          {failed ? 'Could not count' : detail}
        </AppText>
      ) : null}
    </>
  );
  const label11y = `${label}: ${pending ? 'loading' : shown}${detail && !failed ? `, ${detail}` : ''}`;

  return onPress ? (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label11y}
      testID={testID}
      style={({ pressed }) => [styles.stat, style, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      {body}
    </Pressable>
  ) : (
    <View style={[styles.stat, style]} accessible accessibilityLabel={label11y} testID={testID}>
      {body}
    </View>
  );
}

/* ------------------------------------------------------------------ ways in */

export interface ActionItem {
  key: string;
  label: string;
  icon: IconName;
  onPress: () => void;
  /** A count or a word ("New") worth noticing. Nothing when there is nothing. */
  badge?: string | number | null;
  testID?: string;
}

const TINTS = {
  brand: { bg: colors.brandSurface, fg: colors.primary },
  trade: { bg: colors.tradeSurface, fg: colors.trade },
  accent: { bg: colors.accentSurface, fg: colors.sponsored },
} as const;

/** A grid of ways in, each a 44-point-plus tile with its glyph and its words. */
export function ActionGrid({
  items,
  columns = 4,
  tint = 'brand',
  testID,
}: {
  items: ActionItem[];
  columns?: 3 | 4;
  tint?: keyof typeof TINTS;
  testID?: string;
}) {
  if (items.length === 0) return null;
  const tone = TINTS[tint];
  const basis = columns === 4 ? '23%' : '31.5%';

  return (
    <View style={styles.grid} testID={testID}>
      {items.map((item) => {
        const badge = item.badge === 0 || item.badge === '' || item.badge == null ? null : String(item.badge);
        return (
          <Pressable
            key={item.key}
            onPress={item.onPress}
            accessibilityRole="button"
            accessibilityLabel={badge ? `${item.label}, ${badge}` : item.label}
            testID={item.testID}
            style={({ pressed }) => [styles.action, { flexBasis: basis }, pressed && { backgroundColor: colors.surfaceMuted }]}
          >
            <View style={[styles.actionGlyph, { backgroundColor: tone.bg }]}>
              <ProfileIcon name={item.icon} color={tone.fg} />
            </View>
            <AppText variant="caption" color={colors.ink} numberOfLines={2} style={styles.actionLabel}>
              {item.label}
            </AppText>
            {badge ? (
              <View style={styles.actionBadge} testID={item.testID ? `${item.testID}-badge` : undefined}>
                <AppText variant="overline" color={colors.onAccent} style={styles.actionBadgeText}>
                  {badge}
                </AppText>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/* ------------------------------------------------------------------ lists */

/** A bordered list of rows. */
export function ListGroup({ children, testID, style }: { children: React.ReactNode; testID?: string; style?: ViewStyle }) {
  return (
    <View style={[styles.list, style]} testID={testID}>
      {children}
    </View>
  );
}

/** One row of a list: a glyph, what it is, a line about it, a count, a chevron. */
export function ListRow({
  label,
  description,
  icon,
  count,
  countLabel,
  onPress,
  testID,
  last = false,
}: {
  label: string;
  description?: string;
  icon?: IconName;
  count?: number;
  /** What the count is a count OF, said aloud — "3 unread". The number alone is the default. */
  countLabel?: string;
  onPress: () => void;
  testID?: string;
  last?: boolean;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={count ? `${label}, ${countLabel ?? count}` : label}
      style={({ pressed }) => [styles.row, !last && styles.rowDivider, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      {icon ? <ProfileIcon name={icon} size={20} color={colors.inkSoft} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText variant="smallStrong">{label}</AppText>
        {description ? (
          <AppText variant="caption" color={colors.muted} numberOfLines={2}>
            {description}
          </AppText>
        ) : null}
      </View>
      {count ? (
        <Badge label={count > 99 ? '99+' : String(count)} tone="brand" testID={testID ? `${testID}-count` : undefined} />
      ) : null}
      <ProfileIcon name="chevron" size={18} color={colors.muted} />
    </Pressable>
  );
}

/* ------------------------------------------------------------------ who it is */

/**
 * Who is signed in, compactly: the initial, the name, the address, the ONE
 * account type (`lib/accountType.ts` — shopping is every account's, not a
 * badge) and whether the address is verified — and the way to the account's
 * own details. Below it, whatever the screen puts there (a customer's shortcuts).
 */
export function ProfileIdentity({
  user,
  onAccount,
  avatarColor = colors.primary,
  children,
}: {
  user: SessionUser;
  onAccount: () => void;
  avatarColor?: string;
  children?: React.ReactNode;
}) {
  const accountType = accountTypeOf(user);
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;
  const initials =
    [user.firstName, user.lastName]
      .filter(Boolean)
      .map((part) => String(part).trim().charAt(0).toUpperCase())
      .join('')
      .slice(0, 2) || (user.email ?? '?').charAt(0).toUpperCase();

  return (
    <View style={styles.identity} testID="profile-account">
      <View style={styles.identityRow}>
        <View
          style={[styles.avatar, { backgroundColor: avatarColor }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <AppText variant="heading" color={colors.onPrimary}>
            {initials}
          </AppText>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <AppText variant="heading" numberOfLines={1} accessibilityRole="header" testID="profile-name">
            {name}
          </AppText>
          <AppText variant="caption" color={colors.muted} numberOfLines={1}>
            {user.email}
          </AppText>
          <View style={styles.badges}>
            <Badge label={accountTypeLabel(user)} tone={accountType === 'ADMIN' ? 'info' : 'brand'} testID="profile-account-type" />
            {user.emailVerified === undefined ? null : user.emailVerified ? (
              <Badge label="Email verified" tone="success" />
            ) : (
              <Badge label="Email not verified" tone="warning" />
            )}
          </View>
        </View>
        <Pressable
          onPress={onAccount}
          accessibilityRole="button"
          accessibilityLabel="Personal information"
          testID="profile-identity-account"
          hitSlop={4}
          style={({ pressed }) => [styles.identityButton, pressed && { backgroundColor: colors.surfaceMuted }]}
        >
          <ProfileIcon name="settings" color={colors.inkSoft} />
        </Pressable>
      </View>
      {children}
    </View>
  );
}

/* ------------------------------------------------------------------ workspaces */

export type WorkspaceVariant = 'console' | 'trade' | 'light';

const GROUNDS: Record<WorkspaceVariant, { bg: string; fg: string; eyebrow: string; sub: string; border: string }> = {
  console: { bg: colors.primaryDeep, fg: colors.onPrimary, eyebrow: colors.brandBorder, sub: colors.brandSurfaceStrong, border: colors.primaryDeep },
  trade: { bg: colors.trade, fg: colors.onPrimary, eyebrow: colors.tradeBorder, sub: colors.tradeSurface, border: colors.trade },
  light: { bg: colors.surface, fg: colors.ink, eyebrow: colors.primary, sub: colors.muted, border: colors.border },
};

/** The colours a child of a workspace card draws in, by the card's ground. */
export function workspaceInk(variant: WorkspaceVariant) {
  return GROUNDS[variant];
}

/**
 * One workspace, summarised: which it is, the headline about it, and what the
 * screen puts inside — figures, rows, the way into the full workspace. It is a
 * summary and a launcher; the workspace's own screens hold the rest.
 */
export function WorkspaceCard({
  variant,
  eyebrow,
  title,
  subtitle,
  right,
  children,
  testID,
}: {
  variant: WorkspaceVariant;
  eyebrow: string;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  children?: React.ReactNode;
  testID?: string;
}) {
  const ground = GROUNDS[variant];
  return (
    <View
      style={[styles.workspace, { backgroundColor: ground.bg, borderColor: ground.border }]}
      testID={testID}
      accessibilityLabel={`${eyebrow}. ${title}`}
    >
      <View style={styles.workspaceHead}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <AppText variant="overline" color={ground.eyebrow} style={{ textTransform: 'uppercase' }}>
            {eyebrow}
          </AppText>
          <AppText variant="title" color={ground.fg} accessibilityRole="header" testID={testID ? `${testID}-title` : undefined}>
            {title}
          </AppText>
          {subtitle ? (
            <AppText variant="caption" color={ground.sub}>
              {subtitle}
            </AppText>
          ) : null}
        </View>
        {right}
      </View>
      {children}
    </View>
  );
}

/** A full-width button that sits on a workspace card. */
export function WorkspaceButton({
  title,
  onPress,
  kind = 'solid',
  variant,
  icon,
  testID,
  accessibilityHint,
  accessibilityLabel,
}: {
  title: string;
  onPress: () => void;
  /** What a screen reader hears, when it should say more than the button's words. */
  accessibilityLabel?: string;
  kind?: 'solid' | 'outline';
  variant: WorkspaceVariant;
  icon?: IconName;
  testID?: string;
  accessibilityHint?: string;
}) {
  const dark = variant !== 'light';
  const solid = kind === 'solid';
  const bg = solid ? (dark ? colors.surface : colors.primary) : 'transparent';
  const fg = solid ? (dark ? (variant === 'trade' ? colors.trade : colors.primaryDeep) : colors.onPrimary) : dark ? colors.onPrimary : colors.ink;
  const border = solid ? bg : dark ? (variant === 'trade' ? colors.tradeLine : colors.primaryDeepLine) : colors.borderStrong;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      testID={testID}
      style={({ pressed }) => [styles.wsButton, { backgroundColor: bg, borderColor: border }, pressed && { opacity: 0.85 }]}
    >
      {icon ? <ProfileIcon name={icon} size={18} color={fg} /> : null}
      <AppText variant="smallStrong" color={fg} numberOfLines={1}>
        {title}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
  sectionAction: { minHeight: 32, justifyContent: 'center' },

  stat: {
    flexGrow: 1,
    flexBasis: '31%',
    minHeight: 76,
    padding: 10,
    gap: 2,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  statValue: { fontVariant: ['tabular-nums'] },

  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: {
    flexGrow: 1,
    minHeight: 84,
    paddingVertical: 10,
    paddingHorizontal: 4,
    gap: 6,
    alignItems: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  actionGlyph: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { textAlign: 'center', fontWeight: '500', lineHeight: 16 },
  actionBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBadgeText: { fontSize: 10, lineHeight: 12, letterSpacing: 0 },

  list: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 52,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  rowDivider: { borderBottomWidth: 1, borderBottomColor: colors.surfaceSunken },

  identity: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    padding: spacing.lg,
    gap: spacing.md,
  },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  avatar: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: 2 },
  identityButton: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },

  workspace: { borderRadius: radius.lg, borderWidth: 1, padding: spacing.lg, gap: spacing.md },
  workspaceHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  wsButton: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
});
