import { Linking } from 'react-native';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { apiUrl } from '../../config/env';

/**
 * ==========================================================================
 *  INVOICES — the website's, read from the same endpoints
 * ==========================================================================
 *
 * The server decides whether an order has invoices yet (once it has shipped),
 * how many (one per seller), their numbers and every figure on them. Nothing
 * here computes or decides any of it.
 *
 * Opening the PDF uses no extra package: the server mints a five-minute link
 * after its own ownership check, and the phone hands that link to the system —
 * its browser or PDF viewer opens it, saves it or shares it. The app's session
 * token never leaves the app; the link is good for one invoice, for minutes.
 */

export interface InvoiceSummary {
  id: string;
  invoiceNumber: string;
  issuedAt: string;
  orderNumber: string;
  seller: { businessName: string; gstNumber: string | null };
  lineCount: number;
  totals: {
    subtotal: number;
    taxTotal: number;
    deliveryTotal: number | null;
    discountTotal: number | null;
    grandTotal: number;
  };
  sharedOrder: boolean;
}

export interface InvoiceListResult {
  available: boolean;
  reason: string | null;
  invoices: InvoiceSummary[];
}

export interface SellerInvoiceResult {
  available: boolean;
  reason: string | null;
  invoice: InvoiceSummary | null;
}

interface InvoiceFileLink {
  path: string;
  downloadPath: string;
  expiresAt: string;
}

/**
 * Keyed by the order's status where the screen knows it, so an order that
 * moves on (to SHIPPED, say) is asked about again.
 */
export const invoiceKeys = {
  customer: (orderId: string, status?: string) => ['invoices', 'customer', orderId, status ?? null] as const,
  seller: (orderId: string, status?: string) => ['invoices', 'seller', orderId, status ?? null] as const,
  admin: (orderId: string) => ['invoices', 'admin', orderId] as const,
};

/** The customer's invoices for one of their orders. */
export function useOrderInvoices(path: string, orderId: string, { enabled = true, status }: { enabled?: boolean; status?: string } = {}) {
  return useQuery({
    queryKey: invoiceKeys.customer(orderId, status),
    queryFn: ({ signal }) => api.get<InvoiceListResult>(path, { signal }),
    enabled: Boolean(orderId) && enabled,
    retry: false,
  });
}

/** The calling seller's own invoice on an order. */
export function useSellerInvoice(path: string, orderId: string, { enabled = true, status }: { enabled?: boolean; status?: string } = {}) {
  return useQuery({
    queryKey: invoiceKeys.seller(orderId, status),
    queryFn: ({ signal }) => api.get<SellerInvoiceResult>(path, { signal }),
    enabled: Boolean(orderId) && enabled,
    retry: false,
  });
}

/** Every seller's invoice on an order, for an administrator — asked only when opened. */
export function useAdminInvoices(path: string, orderId: string, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: invoiceKeys.admin(orderId),
    queryFn: ({ signal }) => api.get<InvoiceListResult>(path, { signal }),
    enabled: Boolean(orderId) && enabled,
    retry: false,
  });
}

/** Mint the link, then let the phone open it — to view, or as a download. */
export function useOpenInvoice() {
  return useMutation({
    mutationFn: async ({ linkPath, download }: { linkPath: string; download: boolean }) => {
      const link = await api.get<InvoiceFileLink>(linkPath);
      await Linking.openURL(apiUrl(download ? link.downloadPath : link.path));
      return link;
    },
    retry: 0,
  });
}
