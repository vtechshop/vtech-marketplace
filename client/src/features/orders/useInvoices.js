import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { API_BASE_URL } from '@/config/env';

/**
 * ==========================================================================
 *  INVOICES — read from the server, never made here
 * ==========================================================================
 *
 * The server decides everything: whether an order has invoices yet (once it
 * has shipped), how many (one per seller), their numbers and every figure on
 * them. This file only asks, and opens the PDF the server renders.
 *
 * Opening a PDF goes through a five-minute link the server mints after its
 * own ownership check, because a new tab cannot carry this app's bearer token.
 */

/**
 * Keyed by the order's status as well, where the page knows it: an order that
 * moves on (to SHIPPED, say) is asked about again rather than shown the answer
 * it had before.
 */
export const invoiceKeys = {
  customer: (orderId, status) => ['invoices', 'customer', orderId, status ?? null],
  seller: (orderId, status) => ['invoices', 'seller', orderId, status ?? null],
  admin: (orderId) => ['invoices', 'admin', orderId],
};

/** The customer's invoices for one of their orders: `{ available, reason, invoices }`. */
export function useOrderInvoices(orderId, { enabled = true, status } = {}) {
  return useQuery({
    queryKey: invoiceKeys.customer(orderId, status),
    queryFn: () => api.get(ENDPOINTS.customer.orders.invoices(orderId)),
    enabled: Boolean(orderId) && enabled,
  });
}

/** The calling seller's own invoice on an order: `{ available, reason, invoice }`. */
export function useSellerInvoice(orderId, { enabled = true, status } = {}) {
  return useQuery({
    queryKey: invoiceKeys.seller(orderId, status),
    queryFn: () => api.get(ENDPOINTS.vendor.b2b.orderInvoice(orderId)),
    enabled: Boolean(orderId) && enabled,
  });
}

/** Every seller's invoice on an order, for an administrator. */
export function useAdminInvoices(orderId, { enabled = true } = {}) {
  return useQuery({
    queryKey: invoiceKeys.admin(orderId),
    queryFn: () => api.get(ENDPOINTS.admin.orderInvoices(orderId)),
    enabled: Boolean(orderId) && enabled,
  });
}

/**
 * Mint a link and open it: in a new tab to view, or as a download.
 *
 * The tab is opened BEFORE the link is asked for — synchronously, inside the
 * click — so a pop-up blocker treats it as the person's own action. If the
 * server refuses, the tab is closed again and the error is the mutation's.
 */
export function useOpenInvoice(linkPath) {
  return useMutation({
    mutationFn: async ({ download = false } = {}) => {
      const tab = download ? null : window.open('about:blank', '_blank');
      try {
        const link = await api.get(linkPath);
        const url = `${API_BASE_URL}${download ? link.downloadPath : link.path}`;
        if (download) {
          // An attachment: the browser saves it and this page stays where it is.
          window.location.assign(url);
        } else if (tab) {
          tab.opener = null;
          tab.location.replace(url);
        } else {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
        return link;
      } catch (error) {
        tab?.close();
        throw error;
      }
    },
  });
}
