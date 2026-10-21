import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';

/**
 * ==========================================================================
 *  THE SELLER'S STOCK — `client/src/features/vendor/useInventory.js`
 * ==========================================================================
 *
 * Quantities move only through `adjust`, mirroring the API. There is no "save
 * the whole inventory record" mutation, because a form that PUTs a quantity
 * would silently overwrite whatever changed while it was open — and with
 * reservations in play, what changed may be a real customer's order.
 *
 * `available` is READ, never computed: it is on-hand minus live reservations,
 * and reservations move whenever anybody opens a payment. So no query here is
 * served from a cached copy.
 */

const PATHS = {
  inventory: '/vendor/inventory',
  byProduct: (productId: string) => `/vendor/inventory/${productId}`,
  adjust: (productId: string) => `/vendor/inventory/${productId}/adjust`,
  settings: (productId: string) => `/vendor/inventory/${productId}/settings`,
} as const;

interface StockTotals {
  onHand: number;
  reserved: number;
  available: number;
}

/** `Inventory.toSellerJSON()`. Addressed by PRODUCT id everywhere. */
export interface SellerInventory {
  id: string;
  productId: string;
  trackInventory: boolean;
  lowStockThreshold: number;
  unit: string | null;
  totals: StockTotals;
  /** The server's own verdicts, not comparisons made on the phone. */
  isLowStock: boolean;
  isOutOfStock: boolean;
}

/** A row of the list: the record, with the product it belongs to. */
export interface SellerInventoryRow extends SellerInventory {
  product: {
    id: string;
    name: string;
    sku: string | null;
    status: string | null;
    image: string | null;
  } | null;
}

/** A live order holding some of this stock, and until when. */
export interface StockHold {
  orderId: string;
  quantity: number | null;
  heldAt: string;
  expiresAt: string | null;
}

/** Either a relative `delta` or an absolute `setTo`, never both — the server refuses both. */
export type StockAdjustment =
  | { productId: string; delta: number; reason?: string }
  | { productId: string; setTo: number; reason?: string };

export const sellerInventoryKeys = {
  /** Also the prefix of `vendorKeys.inventory()` in useVendor.ts. */
  all: ['vendor', 'inventory'] as const,
  list: (lowStockOnly: boolean) => ['vendor', 'inventory', 'list', { lowStockOnly }] as const,
  lowStock: ['vendor', 'inventory', 'low-stock'] as const,
  detail: (productId: string) => ['vendor', 'inventory', 'detail', productId] as const,
};

interface InventoryPage {
  items: SellerInventoryRow[];
  page: number;
  hasNextPage: boolean;
  total: number;
}

export function useSellerInventory({ lowStockOnly = false }: { lowStockOnly?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: sellerInventoryKeys.list(lowStockOnly),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<InventoryPage> => {
      const envelope = await api.envelope<SellerInventoryRow[]>(PATHS.inventory, {
        params: { page: pageParam, limit: 20, lowStockOnly: lowStockOnly ? true : undefined },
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
    staleTime: 0,
  });
}

/** What is at or under its threshold: the first four, and the server's count of all of them. */
export function useLowStock(enabled = true) {
  return useQuery({
    queryKey: sellerInventoryKeys.lowStock,
    enabled,
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<SellerInventoryRow[]>(PATHS.inventory, {
        params: { page: 1, limit: 4, lowStockOnly: true },
        signal,
      });
      return {
        items: envelope.data ?? [],
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    staleTime: 0,
  });
}

/** One product's stock, and the live orders holding some of it. */
export function useSellerInventoryDetail(productId: string | undefined) {
  return useQuery({
    queryKey: sellerInventoryKeys.detail(productId ?? ''),
    enabled: Boolean(productId),
    queryFn: ({ signal }) =>
      api.get<{ inventory: SellerInventory; activeHolds: StockHold[] }>(
        PATHS.byProduct(productId!),
        { signal },
      ),
    staleTime: 0,
  });
}

/**
 * Reserved counts change under the seller's feet as orders arrive, so the whole
 * list is refetched rather than patched from the response.
 */
function useInvalidateInventory() {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries({ queryKey: sellerInventoryKeys.all });
}

/**
 * Add, remove, or set the exact count.
 *
 * NEVER RETRIED. A retried "add 5" is ten — stock invented from a timeout. The
 * server records a before/after audit entry and refuses to take on-hand below
 * what is already reserved.
 */
export function useAdjustStock() {
  const invalidate = useInvalidateInventory();

  return useMutation({
    mutationFn: ({ productId, ...body }: StockAdjustment) =>
      api.post<{ inventory: SellerInventory }>(PATHS.adjust(productId), body),
    retry: 0,
    onSuccess: invalidate,
  });
}

/** The low-stock warning level. Quantities are not patchable here. */
export function useUpdateInventorySettings() {
  const invalidate = useInvalidateInventory();

  return useMutation({
    mutationFn: (input: { productId: string; patch: { lowStockThreshold: number } }) =>
      api.patch<{ inventory: SellerInventory }>(PATHS.settings(input.productId), input.patch),
    retry: 0,
    onSuccess: invalidate,
  });
}
