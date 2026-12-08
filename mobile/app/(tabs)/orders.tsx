import React, { useRef, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useOrders } from '../../src/features/commerce/useCommerce';
import { useAuth } from '../../src/auth/AuthProvider';
import { OrderCard } from '../../src/components/OrderCard';
import { plural } from '../../src/features/orders/orderDisplay';
import {
  AppText,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  Skeleton,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { useGoToSignIn } from '../../src/auth/useGoToSignIn';
import { mayAutoLoadNextPage, mayLoadNextPage } from '../../src/features/catalog/storefront';
import { useTabBarClearance } from '../../src/components/floatingTabBar';

/**
 * The customer's orders — `client/src/pages/Orders.jsx`.
 *
 * Order history, product first: each card shows what was bought, so an order
 * can be recognised without opening it. All of it is the order's own snapshot,
 * taken at checkout. Nothing is fetched per product.
 *
 * Status is rendered from the server's value, mapped only to a colour. The app
 * has no order state machine and does not decide what any status permits —
 * that arrives per order on the detail screen as `canCancel` and
 * `canConfirmDelivery` (Phase P3).
 *
 * THE LIST IS PAGED BY THE SERVER. The website turns pages; a phone scrolls, so
 * the next page is asked for as the end of the list comes into view. How many
 * orders there are in all is the server's count, shown at the top.
 *
 * The website's list has no status filter, so neither does this one.
 */

export { statusTone } from '../../src/components/OrderCard';

/** Stand-ins with the card's own geometry, so the list does not jump when it lands. */
function OrdersSkeleton() {
  return (
    <View
      style={{ padding: spacing.lg, gap: spacing.md }}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading your orders…"
    >
      <Skeleton width={160} height={28} />
      {[0, 1, 2].map((key) => (
        <Card key={key}>
          <Row justify="space-between">
            <View style={{ gap: 6 }}>
              <Skeleton width={128} height={16} />
              <Skeleton width={160} height={12} />
            </View>
            <Skeleton width={88} height={22} />
          </Row>
          <Row gap={spacing.md} style={{ marginTop: spacing.lg }}>
            <Skeleton width={56} height={56} />
            <View style={{ flex: 1, gap: 8 }}>
              <Skeleton width="75%" height={16} />
              <Skeleton width="50%" height={12} />
            </View>
          </Row>
        </Card>
      ))}
    </View>
  );
}

export default function OrdersScreen() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  // The screen scrolls under the floating tab bar; its foot ends above it.
  const tabBarClearance = useTabBarClearance();
  // Sign in, and come back HERE afterwards — not to Home.
  const goToSignIn = useGoToSignIn();
  const orders = useOrders();
  const [pulling, setPulling] = useState(false);
  /**
   * A next page this screen has asked for and not yet received. Set the moment
   * it is asked for, not when the list re-renders: the end of the list can be
   * reported again before React has drawn `isFetchingNextPage`, and that stale
   * render would ask a second time (React Query's `fetchNextPage` cancels and
   * restarts by default rather than ignoring it).
   */
  const asking = useRef(false);

  if (!isAuthenticated) {
    return (
      <EmptyState
        title="Sign in to see your orders"
        actionLabel="Sign in"
        onAction={goToSignIn}
      />
    );
  }

  if (orders.isPending) return <OrdersSkeleton />;

  // Only when there is nothing to show. A later page that failed leaves the
  // orders already loaded on screen, with the retry at the foot of the list.
  if (orders.isError && !orders.data) {
    const error = orders.error as ApiError;
    return (
      <ErrorState
        error={error}
        title="Could not load your orders"
        message={error.message}
        onRetry={error.isRetryable ? () => void orders.refetch() : undefined}
        testID="orders-error"
      />
    );
  }

  // Every page fetched so far, in order. The server says when there is another.
  const pages = orders.data?.pages ?? [];
  const list = pages.flatMap((page) => page.items);
  // The server's count of all of them, from the newest page it sent.
  const total = pages[pages.length - 1]?.total ?? null;

  // One rule for the next page, shared with the catalogue (`storefront.ts`).
  const paging = {
    hasNextPage: Boolean(orders.hasNextPage),
    isFetchingNextPage: orders.isFetchingNextPage,
    isFetchNextPageError: orders.isFetchNextPageError,
  };
  /** Ask for the next page, unless this screen already has. Settled — loaded or failed — it may be asked again. */
  const askForNextPage = () => {
    if (asking.current) return;
    asking.current = true;
    void orders.fetchNextPage().finally(() => {
      asking.current = false;
    });
  };
  /** The next page, asked for by a person: "Try again" under a page that failed. */
  const loadMore = () => {
    if (mayLoadNextPage(paging)) askForNextPage();
  };

  const refresh = () => {
    setPulling(true);
    void orders.refetch().finally(() => setPulling(false));
  };

  return (
    <FlatList
      style={{ backgroundColor: colors.background }}
      data={list}
      keyExtractor={(order) => order.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1, paddingBottom: tabBarClearance }}
      refreshing={pulling}
      onRefresh={refresh}
      onEndReachedThreshold={0.6}
      testID="orders-list"
      onEndReached={() => {
        // Not while one is loading — and not straight after one FAILED: the end
        // of the list is still on screen, and asking again by itself would be
        // a request loop. The "Try again" below asks again.
        if (mayAutoLoadNextPage(paging)) askForNextPage();
      }}
      ListHeaderComponent={
        list.length > 0 ? (
          <View>
            <AppText variant="title" accessibilityRole="header">
              Your orders
            </AppText>
            {total != null ? (
              <AppText variant="small" color={colors.muted} testID="orders-total">
                {plural(total, 'order', 'orders')}
              </AppText>
            ) : null}
          </View>
        ) : null
      }
      ListFooterComponent={
        orders.isFetchingNextPage ? (
          <Loading label="Loading more…" />
        ) : orders.isFetchNextPageError ? (
          // A page that would not load is said, with the way to ask again.
          <ErrorState
            title="Could not load more orders"
            message={(orders.error as ApiError | null)?.message}
            onRetry={loadMore}
            testID="orders-more-error"
          />
        ) : null
      }
      ListEmptyComponent={
        <EmptyState
          title="No orders yet"
          description="Your purchases will appear here, with what you bought and where each order has got to."
          actionLabel="Browse products"
          // The catalogue — the website's `/products`.
          onAction={() => router.push('/(tabs)/search')}
        />
      }
      renderItem={({ item: order }) => (
        <OrderCard
          order={order}
          // A wholesale order has its own screen, with its own routes behind it.
          onPress={() =>
            router.push(order.channel === 'B2B' ? `/b2b/order/${order.id}` : `/order/${order.id}`)
          }
          testID={`order-${order.id}`}
          note={order.channel === 'B2B' ? 'Wholesale' : undefined}
        />
      )}
    />
  );
}
