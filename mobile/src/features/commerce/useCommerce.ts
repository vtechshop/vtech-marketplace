import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type {
  AddressDTO,
  CartDTO,
  OrderDetail,
  OrderDTO,
  PaymentAttempt,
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
  order: (id: string) => ['orders', id] as const,
  payment: (id: string) => ['payment', id] as const,
};

/* ========================================================================== *
 * Cart
 * ========================================================================== */

export function useCart() {
  return useQuery({
    queryKey: commerceKeys.cart,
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
    mutationFn: (input: { productId: string; quantity: number }) =>
      api.patch<{ cart: CartDTO }>(ENDPOINTS.customer.cart.item(input.productId), {
        quantity: input.quantity,
      }),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: commerceKeys.cart }),
  });
}

export function useRemoveCartItem() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (productId: string) =>
      api.delete<{ cart: CartDTO }>(ENDPOINTS.customer.cart.item(productId)),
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

interface CheckoutSummary {
  lines: {
    productId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }[];
  totals: { subtotal: number; tax: number; delivery: number; grandTotal: number };
  addresses: AddressDTO[];
  sellerCount: number;
  canPlaceOrder: boolean;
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
    queryFn: ({ signal }) =>
      api.get<CheckoutSummary>(ENDPOINTS.customer.orders.checkoutSummary, { signal }),
    staleTime: 0,
  });
}

export function usePlaceOrder() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { shippingAddressId: string }) =>
      api.post<{ order: OrderDTO }>(ENDPOINTS.customer.orders.base, input),
    /**
     * NEVER RETRIED.
     *
     * A retried order is a second order: a second stock hold, a second payment
     * attempt, a second thing to cancel. If this times out the correct
     * recovery is to show the orders list, where the first attempt will appear
     * if it succeeded — not to send it again.
     */
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.cart });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
  });
}

/* ========================================================================== *
 * Orders
 * ========================================================================== */

export function useOrders() {
  return useQuery({
    queryKey: commerceKeys.orders,
    queryFn: ({ signal }) =>
      api.envelope<OrderDTO[]>(ENDPOINTS.customer.orders.base, { signal }),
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
    mutationFn: (orderId: string) => api.post(ENDPOINTS.customer.orders.confirmDelivery(orderId)),
    retry: 0,
    onSuccess: (_data, orderId) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.order(orderId) });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
  });
}

/* ========================================================================== *
 * Payment  (Phase P14)
 * ========================================================================== */

/**
 * Open a payment attempt.
 *
 * The app sends an order id and a method. It does NOT send an amount — the
 * server prices the order and the payment is for that. A client-supplied
 * amount is ignored by the backend, which is asserted by its own test suite.
 */
export function useInitiatePayment() {
  return useMutation({
    mutationFn: (input: { orderId: string; method: string }) =>
      api.post<{ payment: PaymentAttempt }>(ENDPOINTS.customer.payments.base, input),
    /**
     * NEVER RETRIED. Opening two attempts for one order is exactly the
     * double-charge shape this rule exists for. The server deduplicates by
     * idempotency key, and the client does not rely on that.
     */
    retry: 0,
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
      api.post<{ payment: PaymentAttempt }>(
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
 * Poll a payment whose outcome is not yet known.
 *
 * A gateway can leave a payment PENDING while it settles. The app asks the
 * server rather than assuming, and stops as soon as the state is terminal.
 */
export function usePaymentStatus(paymentId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: commerceKeys.payment(paymentId ?? ''),
    enabled: Boolean(paymentId) && enabled,
    queryFn: ({ signal }) =>
      api.get<{ payment: PaymentAttempt }>(ENDPOINTS.customer.payments.byId(paymentId!), {
        signal,
      }),
    refetchInterval: (query) => {
      const status = query.state.data?.payment?.status;
      const settled = ['PAID', 'FAILED', 'CANCELLED', 'REFUNDED', 'EXPIRED'];
      return status && settled.includes(status) ? false : 3000;
    },
  });
}
