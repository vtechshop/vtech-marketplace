import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type {
  InventoryDTO,
  OrderDTO,
  ProductDTO,
  QuotationDTO,
  RFQDTO,
  SellerBalanceDTO,
  ShipmentDTO,
} from '../../api/types';

/**
 * ==========================================================================
 *  VENDOR QUERIES  (Phase P C2, C19)
 * ==========================================================================
 *
 * The seller console's data layer. Every hook calls an endpoint that already
 * existed and was verified in P0 — nothing here is a new API.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS LAYER REFUSES TO DO
 * ---------------------------------------------------------------------------
 * It computes no availability, decides no lifecycle transition, and derives no
 * balance. `available` comes from the server because it is `onHand - reserved`
 * against live reservations, and a phone that worked it out from a cached
 * `onHand` would show stock that is already spoken for — which is an oversell
 * with extra steps (Phase P3).
 *
 * Every list is paginated. A vendor with four thousand products must not pull
 * four thousand rows to a handset (C19).
 */

export const vendorKeys = {
  all: ['vendor'] as const,
  dashboard: () => [...vendorKeys.all, 'dashboard'] as const,
  products: (filters: object) => [...vendorKeys.all, 'products', filters] as const,
  product: (id: string) => [...vendorKeys.all, 'product', id] as const,
  inventory: () => [...vendorKeys.all, 'inventory'] as const,
  orders: (channel: string, status?: string) =>
    [...vendorKeys.all, 'orders', channel, status ?? 'all'] as const,
  order: (id: string) => [...vendorKeys.all, 'order', id] as const,
  rfqs: () => [...vendorKeys.all, 'rfqs'] as const,
  rfq: (id: string) => [...vendorKeys.all, 'rfq', id] as const,
  quotations: () => [...vendorKeys.all, 'quotations'] as const,
  settlements: () => [...vendorKeys.all, 'settlements'] as const,
  balance: () => [...vendorKeys.all, 'balance'] as const,
  campaigns: () => [...vendorKeys.all, 'campaigns'] as const,
  profile: () => [...vendorKeys.all, 'profile'] as const,
};

/* ========================================================================== *
 * Profile and dashboard
 * ========================================================================== */

export function useSellerProfile() {
  return useQuery({
    queryKey: vendorKeys.profile(),
    queryFn: ({ signal }) => api.get<{ seller: Record<string, unknown> }>(ENDPOINTS.vendor.me, { signal }),
    staleTime: 60_000,
  });
}

/* ========================================================================== *
 * Products
 * ========================================================================== */

export function useVendorProducts(filters: { search?: string; status?: string } = {}) {
  return useInfiniteQuery({
    queryKey: vendorKeys.products(filters),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<ProductDTO[]>(ENDPOINTS.vendor.products, {
        params: { page: pageParam, limit: 20, search: filters.search, status: filters.status },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        // The server's count of ALL of them, not of this page.
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

export function useVendorProduct(productId: string | undefined) {
  return useQuery({
    queryKey: vendorKeys.product(productId ?? ''),
    enabled: Boolean(productId),
    queryFn: ({ signal }) =>
      api.get<{ product: ProductDTO; readiness?: unknown }>(
        ENDPOINTS.vendor.productById(productId!),
        { signal },
      ),
  });
}

/**
 * Move a product through its lifecycle.
 *
 * The app sends the TARGET status and the server decides whether the
 * transition is legal — `productStateMachine` on the backend owns that table.
 * A phone that knew the rules would be a second copy of them, and the two
 * would drift the next time a state was added (Phase P3).
 */
export function useTransitionProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { productId: string; status: string; note?: string }) =>
      api.patch(ENDPOINTS.vendor.productStatus(input.productId), {
        status: input.status,
        note: input.note,
      }),
    retry: 0,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: vendorKeys.product(variables.productId) });
      queryClient.invalidateQueries({ queryKey: vendorKeys.all });
    },
  });
}

/* ========================================================================== *
 * Inventory
 * ========================================================================== */

export function useVendorInventory() {
  return useInfiniteQuery({
    queryKey: vendorKeys.inventory(),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<InventoryDTO[]>(ENDPOINTS.vendor.inventory, {
        params: { page: pageParam, limit: 20 },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        // The server's count of ALL of them, not of this page.
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    /**
     * Never cached across a screen visit.
     *
     * `available` is `onHand` minus live reservations, and a stale copy shows
     * stock that is already spoken for.
     */
    staleTime: 0,
  });
}

/**
 * Adjust stock.
 *
 * Sends a DELTA and a reason, not a new absolute value. The server applies it
 * as a conditional `$inc`, which is what makes two concurrent adjustments
 * both land instead of one silently overwriting the other.
 */
export function useAdjustInventory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { productId: string; delta: number; reason: string }) =>
      api.post(ENDPOINTS.vendor.inventoryAdjust(input.productId), {
        delta: input.delta,
        reason: input.reason,
      }),
    /**
     * NEVER RETRIED. A retried adjustment is a second `$inc` — stock invented
     * from a timeout. The screen refetches instead, so the vendor sees the
     * truth rather than a guess.
     */
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: vendorKeys.inventory() }),
  });
}

/* ========================================================================== *
 * Orders — retail AND wholesale
 * ========================================================================== */

/**
 * The seller's order book.
 *
 * `channel` is the parameter Phase O added. Before it, a paid retail order was
 * invisible to the only person who could ship it — so this hook takes it
 * explicitly rather than relying on a default.
 */
export function useVendorOrders(channel: 'B2C' | 'B2B', status?: string) {
  return useInfiniteQuery({
    queryKey: vendorKeys.orders(channel, status),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<OrderDTO[]>(ENDPOINTS.vendor.orders, {
        params: { page: pageParam, limit: 20, channel, status },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        // The server's count of ALL of them, not of this page.
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/**
 * One order, with the server's own view of what may be done to it.
 *
 * `canProcess`, `canReadyToShip`, `canShip` come from the response. The screen
 * renders buttons from those flags and never inspects `order.status` to decide
 * — the state machine lives on the server and has exactly one implementation.
 */
export function useVendorOrder(orderId: string | undefined) {
  return useQuery({
    queryKey: vendorKeys.order(orderId ?? ''),
    enabled: Boolean(orderId),
    queryFn: ({ signal }) =>
      api.get<{
        order: OrderDTO;
        shipments: ShipmentDTO[];
        canProcess: boolean;
        canReadyToShip: boolean;
        canShip: boolean;
        canCancel: boolean;
      }>(ENDPOINTS.vendor.orderById(orderId!), { signal }),
    staleTime: 10_000,
  });
}

/** Every fulfilment step shares one mutation shape and one invalidation. */
function useFulfilmentStep(path: (orderId: string) => string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { orderId: string; body?: unknown }) =>
      api.post(path(input.orderId), input.body ?? {}),
    // Each step moves the order forward through a guarded transition. The
    // server refuses a repeat; the client does not lean on that.
    retry: 0,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: vendorKeys.order(variables.orderId) });
      queryClient.invalidateQueries({ queryKey: vendorKeys.all });
    },
  });
}

export const useProcessOrder = () => useFulfilmentStep(ENDPOINTS.vendor.processOrder);
export const useReadyToShip = () => useFulfilmentStep(ENDPOINTS.vendor.readyToShip);
export const useCreateShipment = () => useFulfilmentStep(ENDPOINTS.vendor.shipments);

/**
 * Dispatch a consignment.
 *
 * CREATING a consignment does not send it: it records what is going. This is
 * the step that says it has left — `POST …/shipments/:id/ship` — and it is what
 * moves the order to SHIPPED. Without it an order stayed "ready to ship" for
 * ever, however many consignments were created for it.
 *
 * The server refuses to dispatch without both a carrier and a tracking
 * reference, and decides whether the order may move; nothing here sets a status.
 */
export function useMarkShipped() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      orderId: string;
      shipmentId: string;
      carrier?: string;
      trackingReference?: string;
    }) =>
      api.post(ENDPOINTS.vendor.shipShipment(input.orderId, input.shipmentId), {
        ...(input.carrier ? { carrier: input.carrier } : {}),
        ...(input.trackingReference ? { trackingReference: input.trackingReference } : {}),
      }),
    retry: 0,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: vendorKeys.order(variables.orderId) });
      queryClient.invalidateQueries({ queryKey: vendorKeys.all });
    },
  });
}

/* ========================================================================== *
 * B2B supplier
 * ========================================================================== */

export function useVendorRfqs(status?: string) {
  return useInfiniteQuery({
    queryKey: [...vendorKeys.rfqs(), status ?? 'all'],
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<RFQDTO[]>(ENDPOINTS.vendor.rfqs, {
        params: { page: pageParam, limit: 20, status },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        // The server's count of ALL of them, not of this page.
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

export function useVendorRfq(rfqId: string | undefined) {
  return useQuery({
    queryKey: vendorKeys.rfq(rfqId ?? ''),
    enabled: Boolean(rfqId),
    queryFn: ({ signal }) => api.get<{ rfq: RFQDTO }>(ENDPOINTS.vendor.rfqById(rfqId!), { signal }),
  });
}

export function useVendorQuotations(status?: string) {
  return useQuery({
    queryKey: [...vendorKeys.quotations(), status ?? 'all'],
    queryFn: ({ signal }) =>
      api.envelope<QuotationDTO[]>(ENDPOINTS.vendor.quotations, {
        params: { limit: 20, status },
        signal,
      }),
    staleTime: 30_000,
  });
}

/* ========================================================================== *
 * Settlement
 * ========================================================================== */

/**
 * The seller's money.
 *
 * READ ONLY, and never cached long. A balance is derived from an immutable
 * ledger on the server; a stale figure on a phone is the kind of number people
 * screenshot and complain about.
 *
 * Carries no bank detail — `PayoutProfile` never stores a full account number
 * and the DTO exposes only a last-4 and a masked holder name (Phase K).
 */
export function useSellerBalance(enabled = true) {
  return useQuery({
    queryKey: vendorKeys.balance(),
    enabled,
    queryFn: ({ signal }) =>
      // `GET /vendor/settlements/balance` — `vendorSettlements.controller.js` `getBalance`.
      api.get<{ balance: SellerBalanceDTO; destination?: unknown }>(ENDPOINTS.vendor.balance, {
        signal,
      }),
    staleTime: 0,
  });
}

export function useSettlements() {
  return useQuery({
    queryKey: vendorKeys.settlements(),
    queryFn: ({ signal }) =>
      api.envelope<unknown[]>(ENDPOINTS.vendor.settlements, { params: { limit: 20 }, signal }),
    staleTime: 30_000,
  });
}

export function usePayouts() {
  return useQuery({
    queryKey: [...vendorKeys.all, 'payouts'],
    queryFn: ({ signal }) =>
      api.envelope<unknown[]>(ENDPOINTS.vendor.payouts, { params: { limit: 20 }, signal }),
    staleTime: 30_000,
  });
}

/* ========================================================================== *
 * Ads
 * ========================================================================== */

export function useCampaigns(status?: string) {
  return useQuery({
    queryKey: [...vendorKeys.campaigns(), status ?? 'all'],
    queryFn: ({ signal }) =>
      api.envelope<Record<string, unknown>[]>(ENDPOINTS.vendor.campaigns, {
        params: { limit: 20, status },
        signal,
      }),
    staleTime: 30_000,
  });
}

/**
 * Campaign lifecycle.
 *
 * The app posts the ACTION; the server owns the campaign state machine and the
 * budget arithmetic. Nothing here computes spend or remaining budget — that
 * identity (`budget = spend + remainingBudget`) is maintained by one atomic
 * `$inc` on the server and must have exactly one owner.
 */
export function useCampaignAction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { campaignId: string; action: 'submit' | 'pause' | 'resume' }) =>
      api.post(`${ENDPOINTS.vendor.campaignById(input.campaignId)}/${input.action}`, {}),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: vendorKeys.campaigns() }),
  });
}
