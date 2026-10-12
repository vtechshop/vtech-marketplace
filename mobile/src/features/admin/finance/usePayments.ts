import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { fetchPage } from './shared';

/**
 * ==========================================================================
 *  PAYMENTS, AND REFUNDING ONE — `features/admin/useAdmin.js` on the website.
 * ==========================================================================
 *
 * `GET /admin/payments` (payment:read:any) and
 * `POST /admin/payments/:paymentId/refund` (payment:refund).
 *
 * NOTHING HERE DECIDES WHETHER A PAYMENT CAN BE REFUNDED, OR FOR HOW MUCH. That
 * is the server's `refundableAmount`; the screen offers the button when it is
 * above zero and the server checks again before any money moves.
 */

const PATHS = {
  payments: '/admin/payments',
  refund: (id: string) => `/admin/payments/${id}/refund`,
};

/** `Payment.toAdminJSON()`. */
export interface AdminPayment {
  id: string;
  orderId: string;
  customerId: string;
  amount: number;
  currency: string;
  provider: string | null;
  method: string | null;
  status: string;
  reference: string | null;
  failure: { code: string; message: string | null } | null;
  refundedAmount: number;
  refundableAmount: number;
  attempt: number;
  initiatedAt: string | null;
  paidAt: string | null;
  updatedAt: string;
  refunds: {
    id: string;
    amount: number;
    status: string;
    reason: string | null;
    providerRefundId: string | null;
    createdAt: string;
    completedAt: string | null;
  }[];
}

/** What `paymentService.refund` answers with. */
export interface RefundResult {
  refunded: boolean;
  pending: boolean;
  duplicate?: boolean;
  refundId?: string;
  amount?: number;
  refundStatus?: string;
  status: string;
  refundedAmount?: number;
}

export interface PaymentListParams {
  page: number;
  limit: number;
  status?: string;
  orderId?: string;
}

export const adminPaymentKeys = {
  all: ['admin', 'payments'] as const,
  list: (params: PaymentListParams) => ['admin', 'payments', params] as const,
};

export function useAdminPayments(params: PaymentListParams, enabled = true) {
  return useQuery({
    queryKey: adminPaymentKeys.list(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<AdminPayment>(PATHS.payments, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

/**
 * Refund a payment.
 *
 * `retry: 0`: a refund is money leaving the business, and one the server did
 * receive must never be sent again on a guess. The idempotency key is the
 * caller's — one per dialog — so a deliberate resend resolves to the same
 * refund rather than a second.
 *
 * `amount` is left out to mean "everything that is left"; the server works
 * that figure out itself.
 */
export function useRefundPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: 0,
    mutationFn: (input: { paymentId: string; idempotencyKey: string; amount?: number; reason?: string }) =>
      api.post<{ refund: RefundResult; payment: AdminPayment }>(PATHS.refund(input.paymentId), {
        idempotencyKey: input.idempotencyKey,
        ...(input.amount !== undefined && { amount: input.amount }),
        ...(input.reason && { reason: input.reason }),
      }),
    // Settled, not just succeeded: after a refusal the list may be stale too
    // (somebody else refunded it), and the row should say what is true now.
    onSettled: () => queryClient.invalidateQueries({ queryKey: adminPaymentKeys.all }),
  });
}
