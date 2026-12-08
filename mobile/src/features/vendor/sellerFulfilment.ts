import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { OrderDTO } from '../../api/types';
import { vendorKeys } from './useVendor';
import type { Page } from './sellerFormat';

/**
 * ==========================================================================
 *  THE FULFILMENT DESK — `features/b2b/useFulfillment.js`, supplier half
 * ==========================================================================
 *
 * The seller's order book and everything done to an order: start work, mark
 * ready, create a consignment, dispatch it, record delivery, record cash
 * collected, cancel. Retail and wholesale both — the routes live under
 * `/vendor/b2b` for historical reasons and `?channel=` picks the half.
 *
 * NOTHING HERE DECIDES WHAT IS ALLOWED. The detail response carries
 * `canProcess`, `canReadyToShip`, `canShip`, `canCancel` and `canCollectCash`
 * from the server's own guards, and the server re-checks every one on the
 * action itself. Those flags are an affordance, not the check.
 *
 * MUTATIONS DO NOT RETRY. Dispatching a pallet twice is two dispatch notices.
 * Creating a consignment also carries an idempotency key, made once per form
 * by the screen — never here, where every retry would get a new one.
 */

const ROUTES = {
  orders: '/vendor/b2b/orders',
  orderById: (id: string) => `/vendor/b2b/orders/${id}`,
  process: (id: string) => `/vendor/b2b/orders/${id}/process`,
  readyToShip: (id: string) => `/vendor/b2b/orders/${id}/ready-to-ship`,
  cancelOrder: (id: string) => `/vendor/b2b/orders/${id}/cancel`,
  confirmDelivery: (id: string) => `/vendor/b2b/orders/${id}/confirm-delivery`,
  collectCash: (id: string) => `/vendor/b2b/orders/${id}/cod/collect`,
  shipments: (id: string) => `/vendor/b2b/orders/${id}/shipments`,
  ship: (orderId: string, shipmentId: string) => `/vendor/b2b/orders/${orderId}/shipments/${shipmentId}/ship`,
} as const;

/* ========================================================================== *
 * Shapes
 * ========================================================================== */

/**
 * `Order.toSellerJSON()` — the order, and THIS seller's own lines within it.
 *
 * `sellerTotals` is what this seller's lines come to. `totals` is the whole
 * order's on a single-seller order (`scope: 'ORDER'`); on an order shared with
 * other sellers it is this seller's own lines too (`scope: 'SELLER'`, delivery
 * and discount null), and the timeline notes, refund details and dispute id are
 * null — the server does not send another seller's figures (Security Fix 4).
 */
export type SellerOrder = Omit<OrderDTO, 'b2b' | 'fulfillment' | 'refundReason'> & {
  fulfillment: {
    shipmentCount: number;
    processingAt: string | null;
    readyAt: string | null;
    shippedAt: string | null;
    deliveredAt: string | null;
  };
  refundReason: string | null;
  sellerTotals: { subtotal: number; taxTotal: number; lineTotal: number };
  /** Whether other sellers are on this order — not who they are. */
  sharedWithOtherSellers: boolean;
  b2b: {
    quotationId: string;
    quotationNumber: string | null;
    rfqId: string | null;
    deliveryTerms: string | null;
    deliveryDays: number | null;
    paymentTerms: string | null;
    packaging: string | null;
  } | null;
};

/** `Shipment.toSellerJSON()`. Not dispatched until `dispatchedAt` is set. */
export interface SellerShipment {
  id: string;
  shipmentNumber: string;
  orderId: string;
  status: string;
  carrier: string | null;
  trackingReference: string | null;
  /** A link the supplier typed. Opened only when it is `http(s)`. */
  trackingUrl: string | null;
  packageCount: number | null;
  lines: { orderItemId: string; productId: string; name: string; sku: string | null; quantity: number }[];
  events: { id: string; status: string; at: string; location: string | null; note: string | null }[];
  dispatchedAt: string | null;
  deliveredAt: string | null;
}

/** `GET /vendor/b2b/orders/:orderId` — `vendorOrders.controller.js` `getOrder`. */
export interface SellerOrderDetail {
  order: SellerOrder;
  shipments: SellerShipment[];
  /** The seller's own working note. Never shown to the buyer. */
  sellerNote: string | null;
  canProcess: boolean;
  canReadyToShip: boolean;
  canShip: boolean;
  canCancel: boolean;
  canCollectCash: boolean;
}

export type OrderChannel = 'B2B' | 'B2C';

/** The status filter — `VendorB2BOrders.jsx` `STATUS_FILTERS`. Values are the server's. */
export const ORDER_STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'CONFIRMED', label: 'Confirmed — start work' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'READY_TO_SHIP', label: 'Ready to ship' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'DISPUTED', label: 'Disputed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

/** What an order is waiting for the supplier to do, in their words. A label, not a rule. */
export function nextAction(status: string): string | null {
  switch (status) {
    case 'CONFIRMED':
      return 'Start processing';
    case 'PROCESSING':
      return 'Mark ready to ship';
    case 'PACKED':
    case 'READY_TO_SHIP':
      return 'Create a shipment';
    case 'SHIPPED':
    case 'IN_TRANSIT':
      return 'Awaiting delivery';
    default:
      return null;
  }
}

/** `features/orders/orderStatus.js` `statusTone`. */
export function orderStatusTone(status: string): 'danger' | 'success' | 'warning' | 'brand' {
  if (['CANCELLED', 'REFUNDED', 'DISPUTED'].includes(status)) return 'danger';
  if (['COMPLETED', 'DELIVERED', 'BUYER_CONFIRMED'].includes(status)) return 'success';
  if (['PENDING', 'PAYMENT_PENDING', 'REFUND_REQUESTED', 'RETURNED'].includes(status)) return 'warning';
  return 'brand';
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

const fulfilmentKeys = {
  all: [...vendorKeys.all, 'fulfilment'] as const,
  list: (filters: object) => [...fulfilmentKeys.all, 'list', filters] as const,
  detail: (id: string) => [...fulfilmentKeys.all, 'detail', id] as const,
};

/** The fulfilment queue. Channel, status and search are all the server's filters. */
export function useSellerOrders(filters: { channel: OrderChannel; status?: string; search?: string }) {
  return useInfiniteQuery({
    queryKey: fulfilmentKeys.list(filters),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<Page<SellerOrder>> => {
      const envelope = await api.envelope<SellerOrder[]>(ROUTES.orders, {
        params: {
          page: pageParam,
          limit: 20,
          channel: filters.channel,
          status: filters.status,
          search: filters.search,
        },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/** States nothing will move an order out of on its own; polling stops there. */
const SETTLED = ['DELIVERED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'DISPUTED'];

/**
 * One order, its consignments and the actions open on it.
 *
 * Re-read every fifteen seconds while the order is still moving, exactly as the
 * website's fulfilment page does (`useB2BOrder`, `poll: true`): a buyer
 * cancelling or confirming delivery changes what the seller may do next.
 */
export function useSellerOrder(orderId: string | undefined) {
  return useQuery({
    queryKey: fulfilmentKeys.detail(orderId ?? ''),
    enabled: Boolean(orderId),
    queryFn: ({ signal }) => api.get<SellerOrderDetail>(ROUTES.orderById(orderId!), { signal }),
    refetchInterval: (query) => {
      const status = query.state.data?.order?.status;
      return status && SETTLED.includes(status) ? false : 15_000;
    },
  });
}

/* ========================================================================== *
 * Writes
 * ========================================================================== */

/** Orders, the dashboard's counts, a dispute and the balance all move with an order. */
function useOrderMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: vendorKeys.all }),
  });
}

export const useStartProcessing = () =>
  useOrderMutation((input: { orderId: string }) => api.post(ROUTES.process(input.orderId), {}));

export const useMarkReadyToShip = () =>
  useOrderMutation((input: { orderId: string }) => api.post(ROUTES.readyToShip(input.orderId), {}));

/** The fields the consignment form sends — a subset of `createShipmentSchema`. */
export interface ShipmentInput {
  orderId: string;
  /** Required by the API. One per form; see the screen. */
  idempotencyKey: string;
  carrier?: string;
  trackingReference?: string;
  packageCount?: number;
}

/** Create a consignment for everything not yet shipped. Does NOT dispatch it. */
export const useCreateConsignment = () =>
  useOrderMutation((input: ShipmentInput) => {
    const { orderId, ...body } = input;
    return api.post(ROUTES.shipments(orderId), body);
  });

/** Dispatch. The server refuses without both a carrier and a tracking reference. */
export const useDispatchConsignment = () =>
  useOrderMutation((input: { orderId: string; shipmentId: string; carrier: string; trackingReference: string }) =>
    api.post(ROUTES.ship(input.orderId, input.shipmentId), {
      carrier: input.carrier,
      trackingReference: input.trackingReference,
    }),
  );

export const useRecordDelivery = () =>
  useOrderMutation((input: { orderId: string }) => api.post(ROUTES.confirmDelivery(input.orderId), {}));

/**
 * Cash on delivery: the seller records that the cash was collected. The server
 * checks the order is theirs, is COD, has been dispatched and is still unpaid.
 */
export const useCollectCash = () =>
  useOrderMutation((input: { orderId: string }) => api.post(ROUTES.collectCash(input.orderId), {}));

export const useCancelSellerOrder = () =>
  useOrderMutation((input: { orderId: string }) => api.post(ROUTES.cancelOrder(input.orderId), {}));
