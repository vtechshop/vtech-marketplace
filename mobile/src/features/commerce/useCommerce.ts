import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { ENDPOINTS } from '../../api/endpoints';
import { ATTEMPT_PAGE_SIZE } from '../payments/razorpayRetry';
import type {
  AddressDTO,
  CartDTO,
  CheckoutView,
  OrderDetail,
  OrderDTO,
  OrderTotals,
  PaymentAttempt,
  PaymentDTO,
  PaymentOptions,
} from '../../api/types';

/**
 * ==========================================================================
 *  CART, CHECKOUT, ORDERS, PAYMENT  (Phase P7, P14, P16)
 * ==========================================================================
 *
 * THE RETRY RULE, WHICH IS THE WHOLE POINT OF THIS FILE
 * ----------------------------------------------------
 * TanStack Query retries failed requests by default. For a GET that is helpful.
 * For a POST that moves money or stock it is a second charge.
 *
 * A timeout does NOT mean the server did nothing. The request may have arrived,
 * committed, and had its response lost on the way back — so retrying is not
 * "trying again", it is doing it twice. Every mutation below therefore sets
 * `retry: 0` unless the endpoint is idempotent by construction, and the ones
 * that move money say why in a comment (Phase P16).
 *
 * The server has its own protections — payment idempotency keys, conditional
 * claims, unique indexes — and they hold regardless. This is the client not
 * leaning on them.
 */

export const commerceKeys = {
  cart: ['cart'] as const,
  addresses: ['addresses'] as const,
  checkoutSummary: ['checkout-summary'] as const,
  orders: ['orders'] as const,
  orderList: ['orders', 'list'] as const,
  order: (id: string) => ['orders', id] as const,
  payment: (id: string) => ['payment', id] as const,
  orderPayments: (orderId: string) => ['payment', 'order', orderId] as const,
  paymentOptions: (orderId: string) => ['payment', 'options', orderId] as const,
  // Under `orders`, so everything that refreshes the orders refreshes a checkout too.
  checkout: (id: string) => ['orders', 'checkout', id] as const,
  checkoutPayments: (id: string) => ['orders', 'checkout', id, 'payments'] as const,
  checkoutPaymentOptions: (id: string) => ['orders', 'checkout', id, 'options'] as const,
};

/* ========================================================================== *
 * Cart
 * ========================================================================== */

export function useCart() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: commerceKeys.cart,
    /**
     * NOT ASKED WHILE SIGNED OUT — the website's `useCart` (`enabled:
     * isAuthenticated`). A cart belongs to an account. Asked without one, the
     * server answers 401; the client then treats that as a session that has
     * ended and empties every cached query, the public catalogue included. The
     * Cart tab is open to a signed-out visitor, so the question must not be put.
     *
     * This decides what is ASKED, not what is allowed: the server authorises
     * every cart request exactly as before.
     */
    enabled: isAuthenticated,
    queryFn: ({ signal }) => api.get<{ cart: CartDTO }>(ENDPOINTS.customer.cart.base, { signal }),
    /**
     * Never served stale.
     *
     * The cart carries availability and price, both of which the server
     * re-evaluates on every read. A cached cart can show an item as in stock
     * after it has sold out — so this always refetches on focus.
     */
    staleTime: 0,
  });
}

export function useAddToCart() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { productId: string; quantity: number }) =>
      api.post<{ cart: CartDTO }>(ENDPOINTS.customer.cart.items, input),
    // Adding to a cart is a SET of a line, not an increment on the server, so a
    // repeat is harmless — but the UI already prevents a double tap and there
    // is nothing to gain from an automatic retry.
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.cart }),
  });
}

export function useUpdateCartItem() {
  const queryClient = useQueryClient();

  return useMutation({
    /**
     * `lineId` is the cart LINE's id (`line.id`). The route is
     * `/customer/cart/items/:itemId` and the server looks the line up by that id
     * — a product id there is simply not found.
     */
    mutationFn: (input: { lineId: string; quantity: number }) =>
      api.patch<{ cart: CartDTO }>(ENDPOINTS.customer.cart.item(input.lineId), {
        quantity: input.quantity,
      }),
    retry: 0,
    onSuccess: () => {
      // Checkout's totals too, if it is open: they are priced from this cart.
      queryClient.invalidateQueries({ queryKey: commerceKeys.checkoutSummary });
      return queryClient.invalidateQueries({ queryKey: commerceKeys.cart });
    },
  });
}

export function useRemoveCartItem() {
  const queryClient = useQueryClient();

  return useMutation({
    /** The cart LINE's id, as above. */
    mutationFn: (lineId: string) =>
      api.delete<{ cart: CartDTO }>(ENDPOINTS.customer.cart.item(lineId)),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.cart }),
  });
}

/**
 * Empty the cart — `DELETE /customer/cart`, the website's "Clear cart".
 *
 * No body and no ids: the route empties the signed-in account's own retail cart
 * and answers with it, empty.
 */
export function useClearCart() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => api.delete<{ cart: CartDTO }>(ENDPOINTS.customer.cart.base),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.cart }),
  });
}

/* ========================================================================== *
 * Addresses
 * ========================================================================== */

export function useAddresses() {
  return useQuery({
    queryKey: commerceKeys.addresses,
    queryFn: ({ signal }) =>
      api.get<{ addresses: AddressDTO[]; maxAllowed: number }>(
        ENDPOINTS.customer.addresses.base,
        { signal },
      ),
    staleTime: 60_000,
  });
}

export function useCreateAddress() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: Partial<AddressDTO>) =>
      api.post<{ address: AddressDTO }>(ENDPOINTS.customer.addresses.base, input),
    // NOT retried: a repeat creates a duplicate address, and the server caps
    // the count at 30 — so silent retries would fill somebody's address book.
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.addresses }),
  });
}

/**
 * Change an address.
 *
 * Only the fields that changed are sent — the server refuses an empty change,
 * and re-validates each one it is given. The address is the caller's own or it
 * is not found: the route is scoped to the signed-in account.
 */
export function useUpdateAddress() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { addressId: string; changes: Partial<AddressDTO> }) =>
      api.patch<{ address: AddressDTO }>(
        ENDPOINTS.customer.addresses.byId(input.addressId),
        input.changes,
      ),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.addresses });
      queryClient.invalidateQueries({ queryKey: commerceKeys.checkoutSummary });
    },
  });
}

/** Make an address the default. The server un-defaults the previous one. */
export function useMakeDefaultAddress() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (addressId: string) =>
      api.patch<{ address: AddressDTO }>(ENDPOINTS.customer.addresses.makeDefault(addressId), {}),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.addresses });
      queryClient.invalidateQueries({ queryKey: commerceKeys.checkoutSummary });
    },
  });
}

export function useDeleteAddress() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (addressId: string) => api.delete(ENDPOINTS.customer.addresses.byId(addressId)),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.addresses }),
  });
}

/* ========================================================================== *
 * Checkout
 * ========================================================================== */

/** `orders.controller.js` `getCheckoutSummary`. */
export interface CheckoutSummary {
  lines: {
    productId: string;
    name: string;
    sku: string | null;
    image: string | null;
    quantity: number;
    unitPrice: number;
    lineSubtotal: number;
    /** The rate the line is taxed at, in basis points (1800 is 18%). */
    taxRateBasisPoints?: number;
    taxAmount: number;
    lineTotal: number;
    /** Which seller the line is from, numbered 1, 2, … in cart order — never the seller's identity. */
    sellerGroup?: number;
  }[];
  totals: OrderTotals;
  addresses: AddressDTO[];
  sellerCount: number;
  /** `MULTI_SELLER_CART` when the cart spans sellers and cannot be placed; otherwise null. */
  blockedReason?: 'MULTI_SELLER_CART' | null;
  canPlaceOrder: boolean;
  /**
   * True when this cart, spanning sellers, WILL be placed as one order per
   * seller and paid once (the platform allows it and the app asked to split).
   */
  multiSellerCheckout?: boolean;
  /** Each seller's own order, as it will be placed. */
  sellerGroups?: { sellerGroup: number; itemCount: number; totals: OrderTotals }[];
}

/** What placing the cart answers: one order, or a checkout of several. */
export interface PlacedCart {
  order: OrderDTO | null;
  checkout?: CheckoutView['checkout'];
  orders?: OrderDTO[];
}

/**
 * The authoritative price of this cart, right now.
 *
 * The app NEVER computes a total. This endpoint re-prices every line against
 * live product data and returns what the order would actually cost, which is
 * also what the payment will be for.
 */
export function useCheckoutSummary() {
  return useQuery({
    queryKey: commerceKeys.checkoutSummary,
    /**
     * `splitBySeller`: this app can pay for a multi-seller checkout, so the
     * server may offer one instead of refusing a mixed cart — when the platform
     * allows it. Placement sends the same flag. As on the website.
     */
    queryFn: ({ signal }) =>
      api.get<CheckoutSummary>(ENDPOINTS.customer.orders.checkoutSummary, {
        params: { splitBySeller: true },
        signal,
      }),
    staleTime: 0,
    // Never a remembered price, and never a second go at a refusal: "your cart
    // is empty" is an answer, not a fault. As on the website.
    gcTime: 0,
    retry: false,
  });
}

export function usePlaceOrder() {
  const queryClient = useQueryClient();

  return useMutation({
    /**
     * An address id and an optional note — `placeOrderSchema`. There is no
     * field through which a price, a quantity or a total could be proposed: the
     * server reads the cart and prices it itself.
     */
    mutationFn: (input: { shippingAddressId: string; note?: string }) =>
      api.post<PlacedCart>(ENDPOINTS.customer.orders.base, { ...input, splitBySeller: true }),
    /**
     * NEVER RETRIED.
     *
     * A retried order is a second order: a second stock hold, a second payment
     * attempt, a second thing to cancel. If this times out the correct
     * recovery is to show the orders list, where the first attempt will appear
     * if it succeeded — not to send it again.
     */
    retry: 0,
    /**
     * A refusal is most often stock that ran out after the screen loaded. The
     * cart and the catalogue are read again so the item that ran out is
     * labelled as such, here and on its product page — the website's rule.
     */
    onError: () => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.cart });
      queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.cart });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
  });
}

/* ========================================================================== *
 * Orders
 * ========================================================================== */

/**
 * The shopper's orders, a page at a time.
 *
 * The server pages this list (ten by default, fifty at most) and says in
 * `meta.pagination` whether there is more. Asking for one page and stopping is
 * how somebody's eleventh order became unreachable.
 */
const ORDERS_PER_PAGE = 20;

export function useOrders() {
  const { isAuthenticated } = useAuth();

  return useInfiniteQuery({
    queryKey: commerceKeys.orderList,
    // Not asked while signed out, for the same reason as the cart — the
    // website's `useOrders` (`enabled: isAuthenticated`).
    enabled: isAuthenticated,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<OrderDTO[]>(ENDPOINTS.customer.orders.base, {
        params: { page: pageParam, limit: ORDERS_PER_PAGE },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        /** How many orders there are in all — the server's count, not this page's. */
        total: envelope.meta?.pagination?.total ?? null,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

/**
 * The three most recent orders, and how many there are in all.
 *
 * What the account screen shows, as the website's dashboard does
 * (`RECENT_ORDERS`). The same route as the full list, asked for three; the key
 * sits under `orders`, so placing, paying for or cancelling an order refreshes
 * it with everything else.
 */
export function useRecentOrders(enabled = true) {
  return useQuery({
    queryKey: [...commerceKeys.orders, 'recent'] as const,
    enabled,
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<OrderDTO[]>(ENDPOINTS.customer.orders.base, {
        params: { page: 1, limit: 3 },
        signal,
      });
      const items = envelope.data ?? [];
      return { items, total: envelope.meta?.pagination?.total ?? items.length };
    },
    staleTime: 30_000,
  });
}

export function useOrder(orderId: string | undefined) {
  return useQuery({
    queryKey: commerceKeys.order(orderId ?? ''),
    enabled: Boolean(orderId),
    queryFn: ({ signal }) =>
      api.get<OrderDetail>(ENDPOINTS.customer.orders.byId(orderId!), { signal }),
    // Carries `canCancel` and `canConfirmDelivery`, which change as the order
    // moves. A stale copy would offer an action the server will refuse.
    staleTime: 10_000,
  });
}

export function useCancelOrder() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { orderId: string; reason?: string }) =>
      api.post(ENDPOINTS.customer.orders.cancel(input.orderId), { reason: input.reason }),
    // Cancellation triggers a refund. Retrying a timed-out cancel is how a
    // refund gets issued twice — the server guards against it, and the client
    // does not test that guard in production.
    retry: 0,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.order(variables.orderId) });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
    // Refused (a payment is still being confirmed): read the order again.
    onError: (_error, variables) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.order(variables.orderId) });
    },
  });
}

/**
 * Confirm receipt.
 *
 * This is what moves the order to DELIVERED, which is the event settlement
 * listens for — so it releases the seller's earnings. Idempotent on the server
 * (a second call answers "already confirmed" and changes nothing), but still
 * not auto-retried: there is no hurry and a user can tap again.
 */
export function useConfirmDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    // An empty object, not no body: the route validates the body as an object.
    mutationFn: (orderId: string) =>
      api.post(ENDPOINTS.customer.orders.confirmDelivery(orderId), {}),
    retry: 0,
    onSuccess: (_data, orderId) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.order(orderId) });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
      // Receiving it is what lets the buyer review what they bought.
      queryClient.invalidateQueries({ queryKey: ['reviews'] });
    },
  });
}

/* ========================================================================== *
 * Payment  (Phase P14)
 * ========================================================================== */

/** In flight: the gateway has not answered yet. Everything else is settled. */
export const PAYMENT_IN_FLIGHT = ['INITIATED', 'PENDING'];

/**
 * A key for one deliberate attempt.
 *
 * Sent with the request that opens an attempt, so that the same request
 * arriving twice — a double tap, a response lost on a bad connection — opens
 * one attempt rather than two. A NEW key is made only when the buyer chooses to
 * try again.
 */
export function newIdempotencyKey(): string {
  return `pay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * How this order may be paid, as the SERVER sees it.
 *
 * Which online methods the configured provider takes, and whether cash on
 * delivery is allowed for this order — with the reason when it is not. The
 * screen renders this list; it never decides a method is available itself.
 */
export function usePaymentOptions(orderId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: commerceKeys.paymentOptions(orderId ?? ''),
    enabled: Boolean(orderId) && enabled,
    queryFn: ({ signal }) =>
      api.get<PaymentOptions>(ENDPOINTS.customer.orders.paymentOptions(orderId!), { signal }),
    staleTime: 0,
    retry: false,
  });
}

/**
 * The attempts already made for an order, newest first.
 *
 * This is how the screen RESUMES: an attempt opened before the app was closed,
 * or before the buyer went to the gateway's page, is found here rather than a
 * second one being opened beside it. Scoped by the server to the signed-in
 * buyer.
 */
export function useOrderPayments(orderId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: commerceKeys.orderPayments(orderId ?? ''),
    enabled: Boolean(orderId) && enabled,
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<PaymentDTO[]>(ENDPOINTS.customer.payments.base, {
        params: { orderId, limit: ATTEMPT_PAGE_SIZE },
        signal,
      });
      return envelope.data ?? [];
    },
    staleTime: 0,
    retry: false,
  });
}

/**
 * Open a payment attempt.
 *
 * The app sends an order id, the method the buyer chose and an idempotency
 * key. It does NOT send an amount — the server prices the order and the payment
 * is for that. A client-supplied amount is ignored by the backend, which is
 * asserted by its own test suite.
 */
export function useInitiatePayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { orderId: string; method: string; idempotencyKey: string }) =>
      api.post<{ payment: PaymentAttempt }>(ENDPOINTS.customer.payments.base, input),
    /**
     * NEVER RETRIED. Opening two attempts for one order is exactly the
     * double-charge shape this rule exists for. The server deduplicates by
     * idempotency key, and the client does not rely on that.
     */
    retry: 0,
    onSuccess: (_data, input) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.orderPayments(input.orderId) });
      // EVERY order read, not only this order — the website's `orderKeys.all`
      // (`usePayments.js`). The key is a prefix: it covers this order, the
      // Orders list and the account screen's recent orders, which all show how
      // an order's payment stands.
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
    /**
     * A refusal can mean the order moved on — a payment that expired here was
     * captured by the gateway after all and has since paid for it ("This order
     * has already been paid for."). The refusal is still shown as the server
     * worded it; the order is read again so the screen shows where it stands.
     * The website does the same (`usePayments.js`).
     */
    onError: (_error, input) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.orderPayments(input.orderId) });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
  });
}

/**
 * Choose cash on delivery.
 *
 * No body: the method is the route, and the amount, the stock and whether cash
 * is allowed at all are read from the order on the server. Nothing here can
 * make an order paid — only the cash being recorded by its seller can.
 */
export function useConfirmCashOnDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (orderId: string) =>
      api.post<{ order: OrderDTO; amountDue: number }>(
        ENDPOINTS.customer.orders.cashOnDelivery(orderId),
        {},
      ),
    retry: 0,
    onSuccess: (_data, orderId) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
      queryClient.invalidateQueries({ queryKey: commerceKeys.paymentOptions(orderId) });
    },
    // Refused: an online payment on this order may still be settling.
    onError: (_error, orderId) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orderPayments(orderId) });
    },
  });
}

/**
 * Abandon an attempt that is still in flight.
 *
 * The server decides whether it can still be cancelled; a payment that has
 * already settled is refused and stays as it is.
 */
export function useCancelPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { paymentId: string; orderId: string }) =>
      api.post<{ payment: PaymentDTO }>(ENDPOINTS.customer.payments.cancel(input.paymentId), {}),
    retry: 0,
    onSuccess: (_data, input) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.payment(input.paymentId) });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orderPayments(input.orderId) });
      // Every order read, as on the website — see `useInitiatePayment`.
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
  });
}

/**
 * Hand the gateway's result back for verification.
 *
 * The SERVER decides whether the payment succeeded, by checking the signature
 * the provider produced. Nothing the app says about success is believed — a
 * forged `outcome: PAID` without a valid signature is rejected, which the
 * backend suite proves.
 */
export function useVerifyPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { paymentId: string; providerPayload: Record<string, unknown> }) =>
      api.post<{ verified: boolean; payment: PaymentDTO }>(
        ENDPOINTS.customer.payments.verify(input.paymentId),
        { providerPayload: input.providerPayload },
      ),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
      queryClient.invalidateQueries({ queryKey: commerceKeys.cart });
    },
  });
}

/**
 * Read a payment, and keep reading while its outcome is not yet known.
 *
 * A gateway can leave a payment PENDING while it settles, and can confirm it by
 * webhook while the buyer is still on the gateway's page. So the app asks the
 * server rather than assuming, and stops as soon as the state is settled.
 *
 * `razorpayPolling` bounds the poll for a Razorpay attempt, which can sit open
 * for the whole of its window: the screen turns it on after something happened
 * (Checkout closed, the app came back) and off when that window has passed.
 * Every other provider polls exactly as it always has.
 */
export function usePaymentStatus(
  paymentId: string | undefined,
  enabled: boolean,
  razorpayPolling = true,
) {
  return useQuery({
    queryKey: commerceKeys.payment(paymentId ?? ''),
    enabled: Boolean(paymentId) && enabled,
    queryFn: ({ signal }) =>
      api.get<{ payment: PaymentDTO }>(ENDPOINTS.customer.payments.byId(paymentId!), {
        signal,
      }),
    refetchInterval: (query) => {
      const current = query.state.data?.payment;
      if (current?.provider === 'razorpay') {
        // A closed attempt can still be captured late, so only paid and refunded end it.
        const finished = current.status === 'PAID' || current.status === 'REFUNDED';
        return razorpayPolling && !finished ? 3000 : false;
      }
      return current && !PAYMENT_IN_FLIGHT.includes(current.status) ? false : 3000;
    },
  });
}

/* ========================================================================== *
 * A multi-seller checkout — one payment, an order per seller
 * ========================================================================== */

/** `{ checkout, orders, paymentRecovery, payment }`, the server's. */
export function useCheckout(checkoutId: string | undefined) {
  return useQuery({
    queryKey: commerceKeys.checkout(checkoutId ?? ''),
    enabled: Boolean(checkoutId),
    queryFn: ({ signal }) => api.get<CheckoutView>(ENDPOINTS.customer.checkouts.byId(checkoutId!), { signal }),
    staleTime: 0,
  });
}

/** How this checkout may be paid, as the SERVER sees it. */
export function useCheckoutPaymentOptions(checkoutId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: commerceKeys.checkoutPaymentOptions(checkoutId ?? ''),
    enabled: Boolean(checkoutId) && enabled,
    queryFn: ({ signal }) =>
      api.get<PaymentOptions>(ENDPOINTS.customer.checkouts.paymentOptions(checkoutId!), { signal }),
    staleTime: 0,
    retry: false,
  });
}

/** The checkout's payment attempts, newest first — each group payment once. */
export function useCheckoutPayments(checkoutId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: commerceKeys.checkoutPayments(checkoutId ?? ''),
    enabled: Boolean(checkoutId) && enabled,
    queryFn: async ({ signal }) =>
      (await api.get<{ payments: PaymentDTO[] }>(ENDPOINTS.customer.checkouts.payments(checkoutId!), { signal }))
        ?.payments ?? [],
    staleTime: 0,
    retry: false,
  });
}

/**
 * Open the ONE payment for every order of the checkout still waiting. NEVER
 * RETRIED, for the same reason as `useInitiatePayment`; one key per attempt.
 */
export function useInitiateCheckoutPayment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { checkoutId: string; method: string; idempotencyKey: string }) =>
      api.post<{ payment: PaymentAttempt }>(ENDPOINTS.customer.checkouts.payments(input.checkoutId), {
        method: input.method,
        idempotencyKey: input.idempotencyKey,
      }),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.orders }),
    onError: () => queryClient.invalidateQueries({ queryKey: commerceKeys.orders }),
  });
}

/** Cash on delivery for every order of the checkout still waiting — all, or none. */
export function useConfirmCheckoutCod() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (checkoutId: string) =>
      api.post<{ amountDue: number }>(ENDPOINTS.customer.checkouts.cashOnDelivery(checkoutId), {}),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.orders }),
    onError: () => queryClient.invalidateQueries({ queryKey: commerceKeys.orders }),
  });
}

/**
 * The checkout read as ONE order for the payment screen — its number, the
 * amount still due, one status — so the screen that pays an order pays a
 * checkout without a second copy of its rules. The website's
 * `checkoutAsPayable` (features/checkouts/useCheckouts.js), the same rules:
 *
 *   status          PAYMENT_PENDING while any order still waits to be paid;
 *                   CANCELLED when every order was cancelled; otherwise CONFIRMED
 *   paymentStatus   VERIFIED once nothing is due and an order was paid — for
 *                   cash on delivery, once every order's cash was collected
 *   payment.method  COD when every order is cash on delivery
 */
export function checkoutAsPayable(view: CheckoutView | undefined | null): (OrderDTO & { isCheckout: true }) | null {
  if (!view?.checkout) return null;
  const { checkout, orders = [] } = view;
  const waiting = (checkout.awaitingOrderIds ?? []).length > 0;
  const allCancelled = orders.length > 0 && orders.every((order) => order.status === 'CANCELLED');
  const anyPaid = orders.some((order) => order.paymentStatus === 'VERIFIED');
  const allPaid = orders.length > 0 && orders.every((order) => order.paymentStatus === 'VERIFIED');
  const allCod = orders.length > 0 && orders.every((order) => order.payment?.method === 'COD');
  const first = orders[0];
  return {
    ...(first as OrderDTO),
    id: checkout.id,
    orderNumber: checkout.checkoutNumber,
    channel: 'B2C',
    status: waiting ? 'PAYMENT_PENDING' : allCancelled ? 'CANCELLED' : 'CONFIRMED',
    paymentStatus: allCod ? (allPaid ? 'VERIFIED' : 'PENDING') : !waiting && anyPaid ? 'VERIFIED' : 'PENDING',
    payment: { method: allCod ? 'COD' : null, collectedAt: null },
    totals: { ...checkout.totals, grandTotal: waiting ? checkout.amountDue : checkout.totals.grandTotal },
    placedAt: checkout.placedAt,
    cancelledAt: null,
    cancellationReason: null,
    checkout: null,
    isCheckout: true,
  };
}
