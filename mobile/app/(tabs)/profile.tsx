import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { SymbolView } from 'expo-symbols';
import { useAuth } from '../../src/auth/AuthProvider';
import { notificationKeys, useUnreadCount } from '../../src/features/notifications/useNotifications';
import { useCartBadge } from '../../src/features/commerce/useCartBadge';
import { commerceKeys, useCart, useRecentOrders } from '../../src/features/commerce/useCommerce';
import { useWishlist, wishlistKeys, type SavedItem } from '../../src/features/wishlist/useWishlist';
import { formatDay, orderStatusTone, plural } from '../../src/features/orders/orderDisplay';
import { LineThumb } from '../../src/components/customer/LineBits';
import { formatMoney } from '../../src/lib/money';
import { ApiError } from '../../src/api/client';
import type { OrderDTO } from '../../src/api/types';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  Row,
  Skeleton,
  roleLabel,
  colors,
  radius,
  spacing,
} from '../../src/ui';
import { useGoToSignIn } from '../../src/auth/useGoToSignIn';
import { useRfqSummary } from '../../src/features/b2b/useB2B';
import { B2B_PERMISSIONS, hasPermission } from '../../src/features/b2b/display';

/**
 * ==========================================================================
 *  PROFILE — the account's hub
 * ==========================================================================
 *
 * The phone's version of the website's dashboard and account pages
 * (`pages/Dashboard.jsx`, `pages/account/*`): who is signed in, what they have
 * been doing, and the way to everything that belongs to them.
 *
 *   shopping     orders, saved items, the cart — with how many of each
 *   at a glance  recent orders, saved items and the cart — the dashboard's panels
 *   account      personal information, password, addresses, notifications
 *   workspaces   the seller, wholesale, affiliate and admin sides this account holds
 *   help         contact and the policies — reachable signed out as well
 *
 * EVERY NUMBER HERE IS A REAL ONE. Orders, saved items, the cart and the unread
 * count each come from the request the matching screen already makes, so
 * nothing here can disagree with the screen it leads to, and no endpoint exists
 * for this screen alone. There is no "profile 80% complete" and no savings
 * total, because the platform stores neither.
 *
 * WHICH ROWS ARE LISTED follows the account's roles and permissions, and that
 * is a convenience, not a lock: every screen behind these rows asks the server
 * for its data, and the server refuses an account that may not have it. Hiding
 * a row protects nothing, and nothing here relies on it.
 *
 * ORDER HISTORY IS A PERMISSION, NOT A GIVEN. The orders API is guarded by
 * `order:read:own`, and an account can be signed in without it — one holding
 * only the seller role, say. For that account the orders panel is not drawn,
 * and because the request lives inside it, the call that would only answer 403
 * is never made. The website's dashboard applies the same rule.
 */

/** The permissions this screen reads — `server/src/constants/permissions.js`, verbatim. */
const ORDER_READ_OWN = 'order:read:own';
const B2B_CATALOG_READ = 'b2b:catalog:read';

const WORKSPACES: { role: string; label: string; description: string; href: string }[] = [
  {
    role: 'VENDOR',
    label: 'Seller console',
    description: 'Products, inventory, orders and settlements',
    href: '/vendor',
  },
  {
    role: 'B2B_BUYER',
    label: 'Wholesale',
    description: 'RFQs, quotations and B2B orders',
    href: '/b2b',
  },
  {
    role: 'AFFILIATE',
    label: 'Affiliate',
    description: 'Referral link, commissions and payouts',
    href: '/affiliate',
  },
  {
    role: 'ADMIN',
    label: 'Administration',
    description: 'Operate and moderate the platform',
    href: '/admin',
  },
];

/** Reachable by anyone, signed in or not — the website's footer. */
const HELP_LINKS: { key: string; label: string; description: string; href: string }[] = [
  { key: 'contact', label: 'Contact us', description: 'Questions about an order or your account', href: '/contact' },
  { key: 'terms', label: 'Terms', description: 'The terms of using the marketplace', href: '/legal/terms' },
  { key: 'privacy', label: 'Privacy', description: 'What we collect, and what we do with it', href: '/legal/privacy' },
  {
    key: 'refund-policy',
    label: 'Refund policy',
    description: 'Cancellations, returns and refunds',
    href: '/legal/refund-policy',
  },
];

function Chevron() {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SymbolView
        name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
        size={20}
        tintColor={colors.muted}
        fallback={<View style={{ width: 20, height: 20 }} />}
      />
    </View>
  );
}

/** One way out of the hub: what it is, a line about it, and a count if there is one. */
function LinkRow({
  label,
  description,
  count,
  countLabel,
  onPress,
  testID,
  last = false,
}: {
  label: string;
  description?: string;
  count?: number;
  /** What the count is a count OF, said aloud — "3 orders". The number alone is the default. */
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
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText variant="bodyStrong">{label}</AppText>
        {description ? (
          <AppText variant="caption" color={colors.muted}>
            {description}
          </AppText>
        ) : null}
      </View>
      {count ? (
        <Badge label={count > 99 ? '99+' : String(count)} tone="brand" testID={testID ? `${testID}-count` : undefined} />
      ) : null}
      <Chevron />
    </Pressable>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: spacing.sm }}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }} accessibilityRole="header">
        {title}
      </AppText>
      <Card style={{ padding: 0, overflow: 'hidden' }}>{children}</Card>
    </View>
  );
}

function HelpGroup({ onOpen }: { onOpen: (href: string) => void }) {
  return (
    <Group title="Help and legal">
      {HELP_LINKS.map((entry, index) => (
        <LinkRow
          key={entry.key}
          label={entry.label}
          description={entry.description}
          onPress={() => onOpen(entry.href)}
          testID={`profile-help-${entry.key}`}
          last={index === HELP_LINKS.length - 1}
        />
      ))}
    </Group>
  );
}

/* ========================================================================== *
 * The dashboard's panels
 * ========================================================================== */

/** A titled block with the way to see all of it — the website's `Panel`. */
function Panel({
  title,
  actionLabel,
  onAction,
  testID,
  children,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
  children: React.ReactNode;
}) {
  return (
    <Card style={{ padding: 0, overflow: 'hidden' }} testID={testID}>
      <View style={styles.panelHeader}>
        <AppText variant="heading" accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </AppText>
        {actionLabel && onAction ? (
          <Pressable
            onPress={onAction}
            hitSlop={12}
            accessibilityRole="link"
            accessibilityLabel={actionLabel}
            testID={testID ? `${testID}-all` : undefined}
          >
            <AppText variant="smallStrong" color={colors.primary}>
              {actionLabel} →
            </AppText>
          </Pressable>
        ) : null}
      </View>
      {children}
    </Card>
  );
}

/** A compact "nothing here yet", with a way out — never a blank box. */
function InlineEmpty({
  title,
  description,
  actionLabel,
  onAction,
  testID,
}: {
  title: string;
  description: string;
  actionLabel: string;
  onAction: () => void;
  testID?: string;
}) {
  return (
    <View style={styles.panelBody}>
      <AppText variant="smallStrong">{title}</AppText>
      <AppText variant="small" color={colors.muted}>
        {description}
      </AppText>
      <View style={{ marginTop: spacing.sm }}>
        <Button title={actionLabel} variant="secondary" size="sm" fullWidth={false} onPress={onAction} testID={testID} />
      </View>
    </View>
  );
}

/** For a panel that is browsing, not a task: a quiet line and the way to ask again. */
function QuietRetry({ message, onRetry, busy }: { message: string; onRetry: () => void; busy: boolean }) {
  return (
    <View style={styles.panelBody}>
      <AppText variant="small" color={colors.muted}>
        {message}
      </AppText>
      <View style={{ marginTop: spacing.sm }}>
        <Button title="Try again" variant="secondary" size="sm" fullWidth={false} onPress={onRetry} loading={busy} />
      </View>
    </View>
  );
}

function RowsSkeleton({ label }: { label: string }) {
  return (
    <View style={styles.panelBody} accessibilityRole="progressbar" accessibilityLabel={label}>
      {[0, 1].map((row) => (
        <Row key={row} gap={spacing.md} style={{ marginBottom: spacing.sm }}>
          <Skeleton width={48} height={48} />
          <View style={{ flex: 1, gap: 6 }}>
            <Skeleton width="60%" height={14} />
            <Skeleton width="40%" height={12} />
          </View>
        </Row>
      ))}
    </View>
  );
}

function OrderRow({ order, onPress, last }: { order: OrderDTO; onPress: () => void; last: boolean }) {
  const lines = order.items ?? [];
  const first = lines[0];
  const count = order.itemCount ?? lines.length;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`View order ${order.orderNumber}`}
      testID={`profile-order-${order.id}`}
      style={({ pressed }) => [
        styles.panelRow,
        !last && styles.rowDivider,
        pressed && { backgroundColor: colors.surfaceMuted },
      ]}
    >
      <LineThumb uri={first?.image} size={52} more={count > 1 ? count - 1 : undefined} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          <AppText variant="smallStrong" numberOfLines={1}>
            {order.orderNumber}
          </AppText>
          <Badge label={order.status} tone={orderStatusTone(order.status)} />
        </Row>
        {first?.name ? (
          <AppText variant="small" color={colors.inkSoft} numberOfLines={1}>
            {first.name}
            {count > 1 ? ` and ${count - 1} more` : ''}
          </AppText>
        ) : null}
        <AppText variant="caption" color={colors.muted} numberOfLines={1}>
          Placed {formatDay(order.placedAt)} · {plural(count, 'item', 'items')} ·{' '}
          {formatMoney(order.totals?.grandTotal)}
        </AppText>
      </View>
      <Chevron />
    </Pressable>
  );
}

/** The three most recent orders, and how many there are in all. */
function RecentOrders({ onOpen }: { onOpen: (href: string) => void }) {
  const query = useRecentOrders();
  const items = query.data?.items ?? [];
  const total = query.data?.total ?? items.length;

  return (
    <Panel
      title="Recent orders"
      testID="profile-recent-orders"
      actionLabel={
        items.length > 0 ? `View all${total > items.length ? ` ${total}` : ''} orders` : undefined
      }
      onAction={() => onOpen('/(tabs)/orders')}
    >
      {query.isPending ? (
        <RowsSkeleton label="Loading your orders" />
      ) : query.isError ? (
        /*
          A failed read is not an empty account. Saying "no orders yet" here
          would tell somebody their purchase history is gone.
        */
        <View style={styles.panelBody}>
          <Alert tone="danger" title="Could not load your orders">
            {(query.error as ApiError | null)?.message ?? 'The server did not return your order history.'}
          </Alert>
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Try again"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={() => void query.refetch()}
              loading={query.isFetching}
            />
          </View>
        </View>
      ) : items.length === 0 ? (
        <InlineEmpty
          title="No orders yet"
          description="Your purchases will appear here."
          actionLabel="Start shopping"
          onAction={() => onOpen('/(tabs)')}
          testID="profile-start-shopping"
        />
      ) : (
        items.map((order, index) => (
          <OrderRow
            key={order.id}
            order={order}
            last={index === items.length - 1}
            // A wholesale order has its own screen, with its own routes behind it.
            onPress={() => onOpen(order.channel === 'B2B' ? `/b2b/order/${order.id}` : `/order/${order.id}`)}
          />
        ))
      )}
    </Panel>
  );
}

/** Four of what has been kept for later. The whole list is the Saved screen's. */
function SavedPanel({
  query,
  items,
  onOpen,
}: {
  query: ReturnType<typeof useWishlist>;
  items: SavedItem[];
  onOpen: (href: string) => void;
}) {
  const shown = items.slice(0, 4);
  const total = query.data?.total ?? items.length;

  return (
    <Panel
      title="Saved items"
      testID="profile-saved-panel"
      actionLabel={shown.length > 0 ? `View all${total > shown.length ? ` ${total}` : ''}` : undefined}
      onAction={() => onOpen('/account/saved')}
    >
      {query.isPending ? (
        <RowsSkeleton label="Loading saved items" />
      ) : query.isError ? (
        <QuietRetry
          message="Your saved items could not be loaded just now."
          onRetry={() => void query.refetch()}
          busy={query.isFetching}
        />
      ) : shown.length === 0 ? (
        <InlineEmpty
          title="Nothing saved yet"
          description="Tap the heart on a product to keep it here for later."
          actionLabel="Browse products"
          onAction={() => onOpen('/(tabs)')}
        />
      ) : (
        shown.map((item, index) => (
          <Pressable
            key={item.id}
            onPress={() => onOpen(`/product/${item.productId}`)}
            accessibilityRole="button"
            accessibilityLabel={item.product?.name ?? 'No longer listed'}
            testID={`profile-saved-${item.productId}`}
            style={({ pressed }) => [
              styles.panelRow,
              index !== shown.length - 1 && styles.rowDivider,
              pressed && { backgroundColor: colors.surfaceMuted },
            ]}
          >
            <LineThumb uri={item.product?.image} size={52} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              {item.product?.brand ? (
                <AppText variant="overline" color={colors.muted} numberOfLines={1} style={{ textTransform: 'uppercase' }}>
                  {item.product.brand}
                </AppText>
              ) : null}
              <AppText variant="smallStrong" numberOfLines={2}>
                {item.product?.name ?? 'No longer listed'}
              </AppText>
              {item.available ? (
                <AppText variant="small" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatMoney(item.product?.price)}
                </AppText>
              ) : (
                <Badge label="Unavailable" tone="warning" />
              )}
            </View>
            <Chevron />
          </Pressable>
        ))
      )}
    </Panel>
  );
}

/** What is in the cart, by its pictures and the server's subtotal. */
function CartPanel({ canWholesale, onOpen }: { canWholesale: boolean; onOpen: (href: string) => void }) {
  const query = useCart();
  const cart = query.data?.cart;
  const lines = cart?.lines ?? [];
  const summary = cart?.summary;
  const quantity = summary?.totalQuantity ?? 0;
  const attention = summary?.unavailableCount ?? 0;

  return (
    <Panel title="Your cart" testID="profile-cart-panel">
      {query.isPending ? (
        <RowsSkeleton label="Loading your cart" />
      ) : query.isError ? (
        <QuietRetry
          message="Your cart could not be loaded just now."
          onRetry={() => void query.refetch()}
          busy={query.isFetching}
        />
      ) : lines.length === 0 ? (
        /*
          An empty cart is the moment to point somewhere, so this is where the
          two shopping sides are offered — as quiet rows.
        */
        <View style={styles.panelBody}>
          <AppText variant="smallStrong">Nothing in your cart yet</AppText>
          <AppText variant="small" color={colors.muted}>
            Continue shopping where you left off.
          </AppText>
          <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
            <ContinueRow label="Retail" hint="Everyday products" onPress={() => onOpen('/(tabs)')} testID="profile-continue-retail" />
            {canWholesale ? (
              <ContinueRow
                label="Wholesale / B2B"
                hint="Business quantities"
                onPress={() => onOpen('/b2b')}
                testID="profile-continue-wholesale"
              />
            ) : null}
          </View>
        </View>
      ) : (
        <View style={[styles.panelBody, { gap: spacing.md }]}>
          <Row gap={spacing.sm}>
            {lines.slice(0, 4).map((line) => (
              <LineThumb key={line.id} uri={line.product?.image} size={48} />
            ))}
            {lines.length > 4 ? (
              <View style={styles.moreTile}>
                <AppText variant="caption" color={colors.inkSoft} style={{ fontWeight: '600' }}>
                  +{lines.length - 4}
                </AppText>
              </View>
            ) : null}
          </Row>

          <View>
            <Row justify="space-between">
              <AppText variant="small" color={colors.muted}>
                {plural(quantity, 'item', 'items')}
              </AppText>
              <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(summary?.subtotal)}
              </AppText>
            </Row>
            {attention > 0 ? (
              <AppText variant="caption" color={colors.warning}>
                {attention} {attention === 1 ? 'item needs' : 'items need'} attention before checkout
              </AppText>
            ) : null}
          </View>

          <Button title="View cart" size="sm" onPress={() => onOpen('/(tabs)/cart')} testID="profile-view-cart" />
        </View>
      )}
    </Panel>
  );
}

function ContinueRow({
  label,
  hint,
  onPress,
  testID,
}: {
  label: string;
  hint: string;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${hint}`}
      testID={testID}
      style={({ pressed }) => [styles.continueRow, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText variant="smallStrong">{label}</AppText>
        <AppText variant="caption" color={colors.muted}>
          {hint}
        </AppText>
      </View>
      <Chevron />
    </Pressable>
  );
}

/** Retail or wholesale — the dashboard's two shopping modes. */
function ShoppingMode({
  eyebrow,
  title,
  description,
  cta,
  wholesale = false,
  onPress,
  testID,
}: {
  eyebrow: string;
  title: string;
  description: string;
  cta: string;
  wholesale?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const tint = wholesale ? colors.trade : colors.primaryDeep;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${description}`}
      testID={testID}
      style={({ pressed }) => [
        styles.mode,
        {
          backgroundColor: wholesale ? colors.tradeSurface : colors.brandSurface,
          borderColor: wholesale ? colors.tradeBorder : colors.brandBorder,
        },
        pressed && { opacity: 0.9 },
      ]}
    >
      <AppText variant="overline" color={tint} style={{ textTransform: 'uppercase' }}>
        {eyebrow}
      </AppText>
      <AppText variant="bodyStrong">{title}</AppText>
      <AppText variant="small" color={colors.inkSoft}>
        {description}
      </AppText>
      <AppText variant="smallStrong" color={tint} style={{ marginTop: spacing.xs }}>
        {cta} →
      </AppText>
    </Pressable>
  );
}

/* ========================================================================== *
 * The screen
 * ========================================================================== */

export default function ProfileScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, isAuthenticated, signOut, refreshProfile } = useAuth();
  // Sign in, and come back HERE afterwards — not to Home.
  const goToSignIn = useGoToSignIn();
  const unread = useUnreadCount();
  const cartCount = useCartBadge();
  const wishlist = useWishlist();
  /**
   * How many orders there are — the dashboard's "Orders" shortcut. The SAME
   * request the recent-orders panel below makes (one cached read, its
   * pagination total), and asked only by an account that may read orders.
   */
  const mayReadOrders = Boolean(isAuthenticated && user?.permissions?.includes(ORDER_READ_OWN));
  const recentOrders = useRecentOrders(mayReadOrders);
  /**
   * Requests waiting on this buyer — the website's Procurement badge, from the
   * server's own summary. Asked only by an account that can hold requests
   * (`b2b:quote:request`), as there: for anyone else it would only be refused.
   */
  const mayRequestQuotes = Boolean(isAuthenticated && hasPermission(user, B2B_PERMISSIONS.quoteRequest));
  const rfqSummary = useRfqSummary(mayRequestQuotes);
  const [showAccess, setShowAccess] = useState(false);
  const [pulling, setPulling] = useState(false);

  // Routes other parts of the app own; typed routes lag behind new files.
  const open = (href: string) => router.push(href as never);

  if (!isAuthenticated || !user) {
    return (
      <ScrollView
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.xl, flexGrow: 1 }}
      >
        <EmptyState
          title="You are not signed in"
          description="Sign in to see your orders, addresses and saved items."
          actionLabel="Sign in"
          onAction={goToSignIn}
        />
        <Button
          title="Create an account"
          variant="ghost"
          onPress={() => router.push('/(auth)/register')}
          testID="profile-register"
        />
        <HelpGroup onOpen={open} />
      </ScrollView>
    );
  }

  const roles = user.roles ?? [];
  const permissions = user.permissions ?? [];
  const canReadOrders = permissions.includes(ORDER_READ_OWN);
  /**
   * Wholesale is open to whoever may BROWSE it — `b2b:catalog:read`, which is
   * what the website's router asks for at `/b2b`, and which every signed-in
   * account holds. Requesting a quote needs more, and the wholesale screens
   * say so themselves.
   */
  const canWholesale = permissions.includes(B2B_CATALOG_READ) || roles.includes('B2B_BUYER');

  const workspaces = WORKSPACES.filter((entry) => roles.includes(entry.role));
  /** What this account does not do yet, and could. The way in is an application, not a switch. */
  const opportunities = [
    roles.includes('VENDOR')
      ? null
      : {
          key: 'sell',
          label: 'Sell on Marketplace',
          description: 'Apply to sell to retail and business buyers',
          href: '/vendor/onboarding',
        },
    roles.includes('AFFILIATE')
      ? null
      : {
          key: 'affiliate',
          label: 'Affiliate programme',
          description: 'Promote listings and earn commission',
          href: '/affiliate',
        },
  ].filter((entry): entry is { key: string; label: string; description: string; href: string } => entry !== null);

  const savedItems = wishlist.data?.items ?? [];
  const savedCount = wishlist.data?.total ?? 0;
  const orderCount = recentOrders.data?.total ?? 0;
  const waitingOnMe = mayRequestQuotes ? rfqSummary.data?.action ?? 0 : 0;
  const initial = (user.firstName ?? user.email ?? '?').trim().charAt(0).toUpperCase();

  /** Everything on this screen, asked for again — the account itself included. */
  const refresh = () => {
    setPulling(true);
    void Promise.all([
      refreshProfile().catch(() => {}),
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders }),
      queryClient.invalidateQueries({ queryKey: commerceKeys.cart }),
      queryClient.invalidateQueries({ queryKey: wishlistKeys.all }),
      queryClient.invalidateQueries({ queryKey: notificationKeys.unread() }),
      mayRequestQuotes ? rfqSummary.refetch() : Promise.resolve(),
    ]).finally(() => setPulling(false));
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.xl }}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} />}
    >
      {/* ------------------------------------------------------------ who it is */}
      <View style={{ gap: spacing.md }}>
        <View>
          <AppText variant="title" accessibilityRole="header">
            Welcome back, {user.firstName}
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Your shopping activity at a glance.
          </AppText>
        </View>

        <Card testID="profile-account">
          <Row gap={spacing.md} align="flex-start">
            <View style={styles.avatar} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <AppText variant="title" color={colors.primaryDeep}>
                {initial}
              </AppText>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="title" numberOfLines={2}>
                {user.firstName} {user.lastName}
              </AppText>
              <AppText variant="small" color={colors.muted} numberOfLines={1}>
                {user.email}
              </AppText>
            </View>
          </Row>
          <Row gap={spacing.xs} style={{ marginTop: spacing.md, flexWrap: 'wrap' }}>
            {roles.map((role) => (
              <Badge key={role} label={roleLabel(role)} tone="brand" />
            ))}
            {user.emailVerified === undefined ? null : user.emailVerified ? (
              <Badge label="Email verified" tone="success" />
            ) : (
              <Badge label="Email not verified" tone="warning" />
            )}
          </Row>
        </Card>
      </View>

      {/* ------------------------------------------------------------- shopping */}
      <Group title="Shopping">
        {canReadOrders ? (
          <LinkRow
            label="Orders"
            description="Track, pay for and review what you have bought"
            count={orderCount}
            countLabel={plural(orderCount, 'order', 'orders')}
            onPress={() => router.push('/(tabs)/orders')}
            testID="profile-orders"
          />
        ) : null}
        <LinkRow
          label="Saved items"
          description="Products you have saved for later"
          count={savedCount}
          onPress={() => router.push('/account/saved')}
          testID="profile-saved"
        />
        <LinkRow
          label="Your cart"
          description="What you are about to buy"
          count={cartCount}
          onPress={() => router.push('/(tabs)/cart')}
          testID="profile-cart"
          last
        />
      </Group>

      {/* ------------------------------------------------------- shopping modes */}
      <View style={{ gap: spacing.md }}>
        <ShoppingMode
          eyebrow="Retail"
          title="Retail shopping"
          description="Browse products and everyday purchases."
          cta="Shop retail"
          onPress={() => open('/(tabs)')}
          testID="profile-mode-retail"
        />
        {canWholesale ? (
          <ShoppingMode
            eyebrow="Wholesale / B2B"
            title="Business purchasing"
            description="Browse wholesale products and buy in business quantities."
            cta="Explore wholesale"
            wholesale
            onPress={() => open('/b2b')}
            testID="profile-mode-wholesale"
          />
        ) : null}
      </View>

      {/* ------------------------------------------------------------- activity */}
      {canReadOrders ? <RecentOrders onOpen={open} /> : null}
      <SavedPanel query={wishlist} items={savedItems} onOpen={open} />
      <CartPanel canWholesale={canWholesale} onOpen={open} />

      {/* -------------------------------------------------------------- account */}
      <Group title="Account">
        <LinkRow
          label="Personal information"
          description="Your name and phone number"
          onPress={() => router.push('/account/profile')}
          testID="profile-details"
        />
        <LinkRow
          label="Password and security"
          description="Change your password"
          onPress={() => router.push('/account/security')}
          testID="profile-security"
        />
        <LinkRow
          label="Addresses"
          description="Manage saved addresses"
          onPress={() => router.push('/account/addresses')}
          testID="profile-addresses"
        />
        <LinkRow
          label="Notifications"
          description={
            unread > 0
              ? `${unread} unread ${unread === 1 ? 'message' : 'messages'}`
              : 'You are all caught up'
          }
          count={unread}
          onPress={() => router.push('/notifications')}
          testID="profile-notifications"
        />
        <LinkRow
          label="Notification settings"
          description="What we tell you about, and how"
          onPress={() => router.push('/notifications/preferences')}
          testID="profile-notification-settings"
          last
        />
      </Group>

      {/* ----------------------------------------------------------- workspaces */}
      {workspaces.length > 0 ? (
        <Group title="Your workspaces">
          {workspaces.map((entry, index) => (
            <LinkRow
              key={entry.role}
              label={entry.label}
              description={entry.description}
              // Wholesale only: how many requests need this buyer's action.
              count={entry.role === 'B2B_BUYER' ? waitingOnMe : undefined}
              countLabel={`${waitingOnMe} ${waitingOnMe === 1 ? 'request needs' : 'requests need'} your action`}
              onPress={() => open(entry.href)}
              testID={`profile-workspace-${entry.role}`}
              last={index === workspaces.length - 1}
            />
          ))}
        </Group>
      ) : null}

      {opportunities.length > 0 ? (
        <Group title="Do more">
          {opportunities.map((entry, index) => (
            <LinkRow
              key={entry.key}
              label={entry.label}
              description={entry.description}
              onPress={() => open(entry.href)}
              testID={`profile-${entry.key}`}
              last={index === opportunities.length - 1}
            />
          ))}
        </Group>
      ) : null}

      <HelpGroup onOpen={open} />

      {/* ------------------------------------------- account access, kept quiet */}
      {permissions.length > 0 ? (
        <Card style={{ padding: 0, overflow: 'hidden' }}>
          <Pressable
            onPress={() => setShowAccess((value) => !value)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showAccess }}
            accessibilityLabel="Account access. What this account is allowed to do"
            testID="profile-access-toggle"
            style={styles.row}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="smallStrong" color={colors.inkSoft}>
                Account access
              </AppText>
              <AppText variant="caption" color={colors.muted}>
                What this account is allowed to do
              </AppText>
            </View>
            <AppText variant="body" color={colors.muted}>
              {showAccess ? '▴' : '▾'}
            </AppText>
          </Pressable>
          {showAccess ? (
            <View style={[styles.panelBody, { borderTopWidth: 1, borderTopColor: colors.border }]} testID="profile-access">
              <AppText variant="caption" color={colors.muted}>
                Granted by the server&apos;s role matrix and re-checked on every request. Shown for
                reference; changing what you can do is not done from here.
              </AppText>
              <Row gap={spacing.xs} style={{ marginTop: spacing.md, flexWrap: 'wrap' }}>
                {permissions.map((permission) => (
                  <Badge key={permission} label={permission} />
                ))}
              </Row>
            </View>
          ) : null}
        </Card>
      ) : null}

      <Button
        title="Sign out"
        variant="secondary"
        onPress={() => void signOut()}
        testID="sign-out"
        accessibilityHint="Ends your session on this device"
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.brandSurfaceStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 60,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  rowDivider: { borderBottomWidth: 1, borderBottomColor: colors.border },
  panelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  panelBody: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  panelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  moreTile: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mode: {
    gap: 2,
    padding: spacing.lg,
    borderWidth: 1,
    borderRadius: radius.lg,
  },
  continueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 52,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
  },
});
