import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { SymbolView } from 'expo-symbols';
import { useAuth } from '../../src/auth/AuthProvider';
import { useUnreadCount } from '../../src/features/notifications/useNotifications';
import { useCartBadge } from '../../src/features/commerce/useCartBadge';
import { useCart, useRecentOrders } from '../../src/features/commerce/useCommerce';
import { useWishlist, type SavedItem } from '../../src/features/wishlist/useWishlist';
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
  colors,
  radius,
  spacing,
} from '../../src/ui';
import { useGoToSignIn } from '../../src/auth/useGoToSignIn';
import { useRfqSummary } from '../../src/features/b2b/useB2B';
import { B2B_PERMISSIONS, hasPermission } from '../../src/features/b2b/display';
import { PERMISSIONS, can } from '../../src/features/admin/permissions';
import { useMySeller } from '../../src/features/vendor/sellerProfile';
import { useAffiliateProfile } from '../../src/features/affiliate/useAffiliate';
import { affiliateLabel } from '../../src/features/affiliate/affiliateDisplay';
import { APP_NAME } from '../../src/features/legal/config';
import { workspaceAccess } from '../../src/lib/accountType';
import {
  ListGroup,
  ListRow,
  ProfileIcon,
  ProfileIdentity,
  SectionTitle,
  type IconName,
} from '../../src/components/profile';
import {
  AdminWorkspace,
  AffiliateWorkspace,
  ProcurementWorkspace,
  SellerWorkspace,
} from '../../src/components/profile/workspaces';
import { useTabBarClearance } from '../../src/components/floatingTabBar';

/**
 * ==========================================================================
 *  PROFILE — the account's hub, led by the workspace it is here for
 * ==========================================================================
 *
 * The phone's version of the website's dashboard, its account pages and its
 * Workspaces menu (`pages/Dashboard.jsx`, `components/layout/Navbar.jsx`).
 *
 *   who it is    the account, its roles, the way to its details
 *   workspaces   console, seller, procurement, affiliate — in that order, the
 *                first with its shortcuts, any other as a card
 *   shopping     orders, saved items, the cart, Retail and Wholesale
 *   account      details, password, addresses, notifications
 *   help         contact and the policies — reachable signed out as well
 *
 * WHO GETS WHICH WORKSPACE is the website's rule, word for word —
 * `workspaceAccess` (src/lib/accountType.ts, the copy of the website's), by
 * account type: a Vendor is never offered Affiliate, an Affiliate never Seller
 * or seller Earnings, a Customer neither, a Business buyer only Procurement.
 * Within that:
 *   Console       `admin:panel:access`
 *   Seller        `GET /vendor/me` says the account is a seller (asked only by
 *                 an account holding `seller:profile:manage`, which every
 *                 seller does — an ordinary customer is never asked)
 *   Earnings      `settlement:read:own` AND a seller
 *   Procurement   `b2b:quote:request`
 *   Affiliate     `GET /affiliate/me` says the affiliate is approved (or
 *                 suspended, read-only)
 * An affiliate APPLICANT gets no workspace: their application is a status row
 * in the Account section, linking to its status screen. Nothing on this screen
 * invites an account to sell or to join the affiliate programme.
 * Showing a workspace grants nothing and hiding one protects nothing: every
 * screen behind these cards asks the server, and the server decides.
 *
 * EVERY NUMBER HERE IS A REAL ONE, from the request the matching screen
 * already makes — one cached read, so the two can never disagree, and no
 * endpoint exists for this screen alone.
 *
 * ORDER HISTORY IS A PERMISSION, NOT A GIVEN. The orders API is guarded by
 * `order:read:own`; an account without it is not shown orders, and the call
 * that would only answer 403 is never made — as on the website's dashboard.
 */

/** The permissions this screen reads — `server/src/constants/permissions.js`, verbatim. */
const ORDER_READ_OWN = 'order:read:own';
const B2B_CATALOG_READ = 'b2b:catalog:read';
const SELLER_PROFILE_MANAGE = 'seller:profile:manage';
const SETTLEMENT_READ_OWN = 'settlement:read:own';

/** Reachable by anyone, signed in or not — the website's footer. */
const HELP_LINKS: { key: string; label: string; description: string; href: string }[] = [
  { key: 'contact', label: 'Contact us', description: 'Questions about an order or your account', href: '/contact' },
  { key: 'terms', label: 'Terms', description: 'The terms of using the marketplace', href: '/legal/terms' },
  { key: 'privacy', label: 'Privacy', description: 'What we collect, and what we do with it', href: '/legal/privacy' },
  {
    key: 'return-replacement-policy',
    label: 'Return & replacement',
    description: 'Replacements for damaged or wrong items, and returns',
    href: '/legal/return-replacement-policy',
  },
  {
    key: 'refund-policy',
    label: 'Refund policy',
    description: 'When and how money is refunded',
    href: '/legal/refund-policy',
  },
  {
    key: 'cancellation-policy',
    label: 'Cancellation policy',
    description: 'When an order can be cancelled',
    href: '/legal/cancellation-policy',
  },
  {
    key: 'shipping-policy',
    label: 'Shipping & delivery',
    description: 'Delivery charges, times and areas',
    href: '/legal/shipping-policy',
  },
  { key: 'seller-terms', label: 'Seller terms', description: 'Fees, payouts and the rules for selling', href: '/legal/seller-terms' },
  { key: 'about', label: `About ${APP_NAME}`, description: 'The marketplace, and the business behind it', href: '/legal/about' },
  {
    key: 'account-deletion',
    label: 'Delete your account',
    description: 'How to ask for your account to be deleted',
    href: '/legal/account-deletion',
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

function HelpGroup({ onOpen }: { onOpen: (href: string) => void }) {
  return (
    <View style={{ gap: spacing.sm }}>
      <SectionTitle title="Help and legal" />
      <ListGroup>
        {HELP_LINKS.map((entry, index) => (
          <ListRow
            key={entry.key}
            label={entry.label}
            description={entry.description}
            onPress={() => onOpen(entry.href)}
            testID={`profile-help-${entry.key}`}
            last={index === HELP_LINKS.length - 1}
          />
        ))}
      </ListGroup>
    </View>
  );
}

/** One shortcut with its count: Orders, Saved, Cart, Addresses. */
function Shortcut({
  label,
  icon,
  count,
  countLabel,
  onPress,
  testID,
}: {
  label: string;
  icon: IconName;
  count?: number;
  countLabel?: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={count ? `${label}, ${countLabel ?? count}` : label}
      testID={testID}
      style={({ pressed }) => [styles.shortcut, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      <ProfileIcon name={icon} size={22} color={colors.primary} />
      <AppText variant="caption" color={colors.ink} style={{ fontWeight: '600' }} numberOfLines={1}>
        {label}
      </AppText>
      {/* No count when there is nothing: a zero is not made into a badge. */}
      {count ? (
        <AppText variant="caption" color={colors.muted} style={{ fontWeight: '700' }} testID={`${testID}-count`}>
          {count > 99 ? '99+' : String(count)}
        </AppText>
      ) : null}
    </Pressable>
  );
}

/** Retail or wholesale, side by side — the dashboard's two shopping modes. */
function ModeTile({
  title,
  hint,
  wholesale = false,
  onPress,
  testID,
}: {
  title: string;
  hint: string;
  wholesale?: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${hint}`}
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
      <AppText variant="smallStrong" color={wholesale ? colors.trade : colors.primaryDeep}>
        {title} →
      </AppText>
      <AppText variant="caption" color={colors.inkSoft} numberOfLines={1}>
        {hint}
      </AppText>
    </Pressable>
  );
}

/** "Sell on Khirana Mart", "Affiliate programme" — what this account could do next. */
function OpportunityTile({
  label,
  hint,
  onPress,
  testID,
}: {
  label: string;
  hint: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${hint}`}
      testID={testID}
      style={({ pressed }) => [styles.opportunity, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      <AppText variant="smallStrong">{label}</AppText>
      <AppText variant="caption" color={colors.muted} numberOfLines={2}>
        {hint}
      </AppText>
    </Pressable>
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

/* ========================================================================== *
 * The screen
 * ========================================================================== */

type WorkspaceKey = 'admin' | 'seller' | 'procurement' | 'affiliate';

export default function ProfileScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, isAuthenticated, signOut, refreshProfile } = useAuth();
  // The screen scrolls under the floating tab bar; its foot ends above it.
  const tabBarClearance = useTabBarClearance();
  // Sign in, and come back HERE afterwards — not to Home.
  const goToSignIn = useGoToSignIn();
  const unread = useUnreadCount();
  const cartCount = useCartBadge();
  const wishlist = useWishlist();
  const permissions = user?.permissions ?? [];
  const holds = (permission: string) => Boolean(isAuthenticated && permissions.includes(permission));

  /**
   * How many orders there are — the dashboard's "Orders" shortcut. The SAME
   * request the recent-orders panel makes (one cached read), and asked only by
   * an account that may read orders.
   */
  const mayReadOrders = holds(ORDER_READ_OWN);
  const recentOrders = useRecentOrders(mayReadOrders);

  /** The website's Procurement entry: `b2b:quote:request`, with its "need your action" count. */
  const mayRequestQuotes = Boolean(isAuthenticated && hasPermission(user, B2B_PERMISSIONS.quoteRequest));
  const rfqSummary = useRfqSummary(mayRequestQuotes);

  /** Seller: `GET /vendor/me`, the only source that knows whether the account is one. */
  const seller = useMySeller(holds(SELLER_PROFILE_MANAGE));
  const isSeller = Boolean(seller.data?.isSeller ?? seller.data?.seller);

  /**
   * Affiliate: `GET /affiliate/me`, which answers "not registered" rather than
   * refusing — asked for every signed-in account, because an APPLICANT holds no
   * affiliate permission yet still needs the way back to their application.
   * The workspace is for an approved (or suspended, read-only) affiliate only.
   */
  const affiliate = useAffiliateProfile();
  const affiliateRecord = affiliate.data?.isRegistered ? affiliate.data.affiliate : null;
  const affiliateProfile =
    affiliateRecord && (affiliateRecord.status === 'ACTIVE' || affiliateRecord.status === 'SUSPENDED')
      ? affiliateRecord
      : null;
  /** Pending, not approved or closed: a link to the status, never an invitation. */
  const affiliateApplication = affiliateRecord && !affiliateProfile ? affiliateRecord : null;

  const [showAccess, setShowAccess] = useState(false);
  const [pulling, setPulling] = useState(false);

  // Routes other parts of the app own; typed routes lag behind new files.
  const open = (href: string) => router.push(href as never);

  if (!isAuthenticated || !user) {
    return (
      <ScrollView
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.xl, flexGrow: 1, paddingBottom: tabBarClearance }}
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
  const canReadOrders = permissions.includes(ORDER_READ_OWN);
  /**
   * Wholesale is open to whoever may BROWSE it — `b2b:catalog:read`, which is
   * what the website's router asks for at `/b2b`, and which every signed-in
   * account holds. Requesting a quote needs more, and the wholesale screens
   * say so themselves.
   */
  const canWholesale = permissions.includes(B2B_CATALOG_READ) || roles.includes('B2B_BUYER');

  /** Which workspaces this account type is offered — the one rule, shared with the website. */
  const access = workspaceAccess(user, { isSeller, affiliateRecord });

  /** The workspaces this account holds, in the order the Profile leads with them. */
  const workspaces: WorkspaceKey[] = [
    can(user, PERMISSIONS.ADMIN_PANEL_ACCESS) ? ('admin' as const) : null,
    access.seller && isSeller && seller.data?.seller ? ('seller' as const) : null,
    access.procurement && mayRequestQuotes ? ('procurement' as const) : null,
    access.affiliate && affiliateProfile ? ('affiliate' as const) : null,
  ].filter((key): key is WorkspaceKey => key !== null);
  const primary = workspaces[0];
  const shopper = workspaces.length === 0;

  /** The website's Earnings entry: `settlement:read:own` and a seller, never an affiliate. */
  const mayEarnings = access.sellerEarnings && permissions.includes(SETTLEMENT_READ_OWN);

  /**
   * The way into the seller workspace for an account that IS on the seller
   * side (an administrator, or a Vendor with no shop yet) — the website's "Sell"
   * menu item. Never shown to a Customer, an Affiliate or a Business buyer:
   * they start selling from Create Account or the onboarding screen itself.
   */
  const sellEntry = access.seller && !isSeller && !seller.isLoading;

  /**
   * An affiliate application that is not (yet) an affiliate workspace: a plain
   * status row in the Account section, linking to its status screen. For an
   * applicant that is `access.affiliateApplication`; an account offered the
   * workspace whose record is not approved (an administrator's) keeps its row.
   */
  const affiliateStatusRow =
    access.affiliateApplication ?? (access.affiliate && affiliateApplication ? affiliateApplication.status : null);

  const savedItems = wishlist.data?.items ?? [];
  const savedCount = wishlist.data?.total ?? 0;
  const orderCount = recentOrders.data?.total ?? 0;

  /** Everything on this screen, asked for again — the account itself included. */
  const refresh = () => {
    setPulling(true);
    void Promise.all([
      refreshProfile().catch(() => {}),
      queryClient.refetchQueries({ type: 'active' }),
    ]).finally(() => setPulling(false));
  };

  const shortcuts = (
    <View style={styles.shortcuts} testID="profile-shortcuts">
      {canReadOrders ? (
        <Shortcut
          label="Orders"
          icon="box"
          count={orderCount}
          countLabel={plural(orderCount, 'order', 'orders')}
          onPress={() => router.push('/(tabs)/orders')}
          testID="profile-orders"
        />
      ) : null}
      <Shortcut label="Saved" icon="heart" count={savedCount} onPress={() => router.push('/account/saved')} testID="profile-saved" />
      <Shortcut label="Cart" icon="cart" count={cartCount} onPress={() => router.push('/(tabs)/cart')} testID="profile-cart" />
      {shopper ? (
        <Pressable
          onPress={() => router.push('/account/addresses')}
          accessibilityRole="button"
          accessibilityLabel="Addresses"
          testID="profile-addresses"
          style={({ pressed }) => [styles.shortcut, pressed && { backgroundColor: colors.surfaceMuted }]}
        >
          <ProfileIcon name="pin" size={22} color={colors.primary} />
          <AppText variant="caption" color={colors.ink} style={{ fontWeight: '600' }}>
            Addresses
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            Manage
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );

  /** Retail replacement requests, beside the orders they were made on. */
  const replacements = canReadOrders ? (
    <ListGroup>
      <ListRow
        label="Replacement requests"
        description="Items you asked to have replaced"
        icon="refresh"
        onPress={() => router.push('/account/replacements' as never)}
        testID="profile-replacements"
        last
      />
    </ListGroup>
  ) : null;

  const modes = (
    <View style={styles.pair}>
      <ModeTile title="Shop retail" hint="Everyday purchases" onPress={() => open('/(tabs)')} testID="profile-mode-retail" />
      {canWholesale ? (
        <ModeTile title="Wholesale" hint="Bulk pricing · RFQ" wholesale onPress={() => open('/b2b')} testID="profile-mode-wholesale" />
      ) : null}
    </View>
  );

  const renderWorkspace = (key: WorkspaceKey) => {
    const isPrimary = key === primary;
    switch (key) {
      case 'admin':
        return <AdminWorkspace key={key} user={user} primary={isPrimary} open={open} />;
      case 'seller':
        return seller.data?.seller ? (
          <SellerWorkspace key={key} seller={seller.data.seller} mayEarnings={mayEarnings} primary={isPrimary} open={open} />
        ) : null;
      case 'procurement':
        return (
          <ProcurementWorkspace
            key={key}
            summary={{
              data: rfqSummary.data as Record<string, number> | undefined,
              isPending: rfqSummary.isPending,
              isError: rfqSummary.isError,
            }}
            primary={isPrimary}
            open={open}
          />
        );
      case 'affiliate':
        return affiliateProfile ? (
          <AffiliateWorkspace key={key} user={user} profile={affiliateProfile} primary={isPrimary} open={open} />
        ) : null;
    }
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={{ paddingBottom: tabBarClearance + spacing.lg }}
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} />}
      testID="profile"
    >
      {/* ------------------------------------------------------------ who it is */}
      <ProfileIdentity
        user={user}
        onAccount={() => router.push('/account/profile')}
        avatarColor={primary === 'admin' ? colors.primaryDeep : primary === 'procurement' ? colors.trade : colors.primary}
      >
        {/* A shopper's own shortcuts live with who they are. */}
        {shopper ? shortcuts : null}
      </ProfileIdentity>

      <View style={styles.body}>
        {/* ----------------------------------------------------------- workspaces */}
        {workspaces.length > 0 ? (
          <View style={{ gap: spacing.xl }} testID="profile-workspaces">
            {workspaces.map(renderWorkspace)}
          </View>
        ) : null}

        {/* ------------------------------------------------------------- shopping */}
        {shopper ? (
          <>
            {canReadOrders ? <RecentOrders onOpen={open} /> : null}
            {replacements}
            <CartPanel canWholesale={canWholesale} onOpen={open} />
            <SavedPanel query={wishlist} items={savedItems} onOpen={open} />
            {modes}
          </>
        ) : (
          <View style={{ gap: spacing.sm }} testID="profile-your-shopping">
            <SectionTitle
              title="Your shopping"
              actionLabel={canReadOrders ? 'Orders' : undefined}
              onAction={() => router.push('/(tabs)/orders')}
              testID="profile-your-orders"
            />
            {shortcuts}
            {replacements}
            {modes}
          </View>
        )}

        {/* ----------------------------------------------- the seller side, no shop yet */}
        {sellEntry ? (
          <View style={styles.pair}>
            <OpportunityTile
              label={`Sell on ${APP_NAME}`}
              hint="Apply to sell to retail and business buyers"
              onPress={() => open('/vendor/onboarding')}
              testID="profile-sell"
            />
          </View>
        ) : null}

        {/* -------------------------------------------------------------- account */}
        <View style={{ gap: spacing.sm }}>
          <SectionTitle title="Account" />
          <ListGroup>
            <ListRow
              label="Personal information"
              description="Your name and phone number"
              icon="person"
              onPress={() => router.push('/account/profile')}
              testID="profile-details"
            />
            <ListRow
              label="Password and security"
              description="Change your password"
              icon="lock"
              onPress={() => router.push('/account/security')}
              testID="profile-security"
            />
            {/* An affiliate application's status — a row, not an invitation. Nobody joins from here: applying is on Create Account only. */}
            {affiliateStatusRow ? (
              <ListRow
                label="Affiliate application"
                description={affiliateLabel(affiliateStatusRow)}
                icon="percent"
                onPress={() => open('/affiliate')}
                testID="profile-affiliate-application"
              />
            ) : null}
            {/* Phase 3. Apply for (or see the status of) business buying, on this account. */}
            <ListRow
              label="Business buyer"
              description="Apply to buy at wholesale terms"
              icon="seller"
              onPress={() => router.push('/account/business-buyer' as never)}
              testID="profile-business-buyer"
            />
            {shopper ? null : (
              <ListRow
                label="Addresses"
                description="Manage saved addresses"
                icon="pin"
                onPress={() => router.push('/account/addresses')}
                testID="profile-addresses"
              />
            )}
            <ListRow
              label="Notifications"
              description={
                unread > 0 ? `${unread} unread ${unread === 1 ? 'message' : 'messages'}` : 'You are all caught up'
              }
              icon="bell"
              count={unread}
              countLabel={`${unread} unread`}
              onPress={() => router.push('/notifications')}
              testID="profile-notifications"
            />
            <ListRow
              label="Notification settings"
              description="What we tell you about, and how"
              icon="tune"
              onPress={() => router.push('/notifications/preferences')}
              testID="profile-notification-settings"
              last
            />
          </ListGroup>
        </View>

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
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.xl },
  shortcuts: { flexDirection: 'row', gap: spacing.sm },
  shortcut: {
    flex: 1,
    minHeight: 72,
    paddingVertical: 10,
    paddingHorizontal: 4,
    gap: 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  pair: { flexDirection: 'row', gap: spacing.sm },
  mode: { flex: 1, minHeight: 56, padding: spacing.md, gap: 2, borderWidth: 1, borderRadius: radius.md },
  opportunity: {
    flex: 1,
    minHeight: 64,
    padding: spacing.md,
    gap: 2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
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
