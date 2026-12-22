import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { SellerBalanceDTO } from '../../api/types';
import { vendorKeys } from './useVendor';
import type { Page } from './sellerFormat';

/**
 * ==========================================================================
 *  THE SELLER'S MONEY — `features/settlement/useSettlement.js`, seller half
 * ==========================================================================
 *
 * NOT ONE FIGURE ON ANY SCREEN IS COMPUTED HERE. No sum over a ledger, no fee
 * arithmetic, no "payable minus processing". Every number arrives from the
 * server already worked out, because a phone that recomputes money will
 * eventually disagree with the server that pays it.
 *
 * WHAT A PAYOUT REQUEST CARRIES: an idempotency key, and nothing else. No
 * amount — the server claims whatever is payable. No destination — it reads the
 * verified one it already holds. No seller id — that is the session's.
 *
 * WHAT THE SERVER MAY REFUSE, AND THIS NEVER WORKS AROUND: a balance under the
 * minimum, an unverified destination, payout requests being paused, and the
 * cooling-off period after the destination was changed. Each refusal is shown
 * in the server's own words.
 *
 * `retry: 0` on both writes. An automatic retry of "send me my money" is the
 * one request that must not be repeated without a person deciding to.
 */

const ROUTES = {
  balance: '/vendor/settlements/balance',
  /** The statement, by the seller-facing name the website uses for it. */
  history: '/vendor/settlements/history',
  payouts: '/vendor/payouts',
  destination: '/vendor/payouts/destination',
} as const;

/* ========================================================================== *
 * Shapes
 * ========================================================================== */

/** The terms, stated where the money is — `vendorSettlements.controller.js` `getBalance`. */
export interface SettlementTerms {
  platformFeeBasisPoints: number;
  b2cFeeBasisPoints: number;
  b2bFeeBasisPoints: number;
  holdDays: number;
  /** Paise. A request below this is refused. */
  minimumPayoutAmount: number;
  payoutRequestsOpen: boolean;
  /**
   * Retail earnings are held until the customer's replacement window closes,
   * whatever `holdDays` says. Absent from an older server.
   */
  replacementWindowDays?: number;
  /** Minutes after the window closes before the earnings are released. Absent from an older server. */
  releaseMarginMinutes?: number;
}

/** Why an earning is held — the server's reasons. */
export type HoldReason = 'REPLACEMENT_REQUEST' | 'REPLACEMENT_WINDOW' | 'HOLD_PERIOD';

/** The held amount, explained. Every figure is the server's. */
export interface HoldSummary {
  /** Paise. */
  total: number;
  /** ISO; null when nothing held has a release date. */
  nextReleaseAt: string | null;
  byReason: {
    /** A `HoldReason`; an unknown one is shown by its own name. */
    reason: string;
    /** Paise. */
    amount: number;
    entries: number;
    nextReleaseAt: string | null;
  }[];
}

/**
 * `PayoutProfile.toSafeJSON()` — the ONLY form a destination ever takes here.
 * The account number is not in it: the server forwards that to the payout
 * provider and never stores it.
 */
export interface PayoutDestination {
  id: string;
  accountHolderName: string;
  bankName: string | null;
  /** Already masked: "••••1234". */
  maskedAccount: string;
  last4: string;
  ifsc: string;
  status: string;
  /** Verified, and addressable at the provider. */
  isPayable: boolean;
  rejectionReason: string | null;
  lastChangedAt: string | null;
}

export interface SellerEarnings {
  balance: SellerBalanceDTO;
  terms: SettlementTerms;
  destination: PayoutDestination | null;
  /** Absent from an older server: then neither the next release nor the split is shown. */
  hold?: HoldSummary;
}

/** `SettlementLedgerEntry.toSellerJSON()`. */
export interface StatementEntry {
  id: string;
  type: string;
  state: string;
  /** Positive for a credit, negative for a debit. The server's sign. */
  signedAmount: number;
  orderNumber: string | null;
  createdAt: string;
  /** Why a HELD entry is held (a `HoldReason`); null otherwise. Absent from an older server. */
  holdReason?: string | null;
  /** ISO; null when not HELD or while a replacement request is in progress. Absent from an older server. */
  expectedReleaseAt?: string | null;
}

/** `Payout.toPayeeJSON()`. */
export interface SellerPayout {
  id: string;
  payoutNumber: string;
  amount: number;
  status: string;
  destination: { accountHolderName: string | null; bankName: string | null; last4: string | null } | null;
  failureReason: string | null;
  requestedAt: string;
}

/** `upsertPayoutProfileSchema`. */
export interface DestinationInput {
  accountHolderName: string;
  accountNumber: string;
  confirmAccountNumber: string;
  ifsc: string;
  bankName?: string;
}

/* ========================================================================== *
 * Words — `features/settlement/settlementDisplay.js`
 * ========================================================================== */

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

const titleCase = (value: string) =>
  String(value ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

const ENTRY_LABELS: Record<string, string> = {
  SELLER_EARNING: 'Sale',
  PLATFORM_FEE: 'Platform fee',
  SELLER_REVERSAL: 'Refund',
  PLATFORM_FEE_REVERSAL: 'Fee returned',
};

export const ENTRY_TONES: Record<string, Tone> = {
  SELLER_EARNING: 'success',
  PLATFORM_FEE: 'neutral',
  SELLER_REVERSAL: 'danger',
  PLATFORM_FEE_REVERSAL: 'neutral',
};

const STATE_LABELS: Record<string, string> = {
  HELD: 'On hold',
  PAYABLE: 'Available',
  PROCESSING: 'Paying out',
  PAID: 'Paid',
};

export const STATE_TONES: Record<string, Tone> = {
  HELD: 'warning',
  PAYABLE: 'success',
  PROCESSING: 'brand',
  PAID: 'neutral',
};

const PAYOUT_LABELS: Record<string, string> = {
  REQUESTED: 'Requested',
  PROCESSING: 'In progress',
  PAID: 'Paid',
  FAILED: 'Failed',
  UNKNOWN: 'Needs checking',
  CANCELLED: 'Cancelled',
};

export const PAYOUT_TONES: Record<string, Tone> = {
  REQUESTED: 'neutral',
  PROCESSING: 'brand',
  PAID: 'success',
  FAILED: 'danger',
  // Warning, not danger. UNKNOWN is an open question, not a failure, and red
  // would tell a seller their payout failed when it may well have succeeded.
  UNKNOWN: 'warning',
  CANCELLED: 'neutral',
};

const DESTINATION_LABELS: Record<string, string> = {
  UNVERIFIED: 'Not verified',
  PENDING: 'Awaiting verification',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
};

export const DESTINATION_TONES: Record<string, Tone> = {
  UNVERIFIED: 'warning',
  PENDING: 'warning',
  VERIFIED: 'success',
  REJECTED: 'danger',
};

/** Each falls back to a readable form rather than rendering blank on a new value. */
export const entryLabel = (type: string) => ENTRY_LABELS[type] ?? titleCase(type);
export const stateLabel = (state: string) => STATE_LABELS[state] ?? titleCase(state);
export const payoutLabel = (status: string) => PAYOUT_LABELS[status] ?? titleCase(status);
export const destinationLabel = (status: string) => DESTINATION_LABELS[status] ?? titleCase(status);

/** The statement filters. Values are the server's enums; labels are the badges' own. */
export const STATE_FILTERS = [
  { value: '', label: 'Any state' },
  ...['HELD', 'PAYABLE', 'PROCESSING', 'PAID'].map((value) => ({ value, label: stateLabel(value) })),
];

export const TYPE_FILTERS = [
  { value: '', label: 'Any kind' },
  ...['SELLER_EARNING', 'PLATFORM_FEE', 'SELLER_REVERSAL', 'PLATFORM_FEE_REVERSAL'].map((value) => ({
    value,
    label: entryLabel(value),
  })),
];

/* ========================================================================== *
 * Reads
 * ========================================================================== */

const moneyKeys = {
  all: [...vendorKeys.all, 'money'] as const,
  earnings: () => [...moneyKeys.all, 'earnings'] as const,
  statement: (filters: object) => [...moneyKeys.all, 'statement', filters] as const,
  payouts: () => [...moneyKeys.all, 'payouts'] as const,
};

/**
 * The balance, the terms it is held under and where it will be sent — one
 * response, so the three cannot disagree. Never cached: the server releases any
 * hold that has just elapsed before answering, and a stale figure is the one a
 * payout request would not act on.
 */
export function useSellerEarnings() {
  return useQuery({
    queryKey: moneyKeys.earnings(),
    queryFn: ({ signal }) => api.get<SellerEarnings>(ROUTES.balance, { signal }),
    staleTime: 0,
  });
}

/** Every sale, fee and refund behind the balance. Paged and filtered by the server. */
export function useSellerStatement(filters: { state?: string; type?: string }) {
  return useInfiniteQuery({
    queryKey: moneyKeys.statement(filters),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<Page<StatementEntry>> => {
      const envelope = await api.envelope<StatementEntry[]>(ROUTES.history, {
        params: { page: pageParam, limit: 20, state: filters.state, type: filters.type },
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

export function useSellerPayoutList(limit = 20) {
  return useInfiniteQuery({
    queryKey: [...moneyKeys.payouts(), limit],
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<Page<SellerPayout>> => {
      const envelope = await api.envelope<SellerPayout[]>(ROUTES.payouts, {
        params: { page: pageParam, limit },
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

/* ========================================================================== *
 * Writes
 * ========================================================================== */

/**
 * A payout changes the balance, the statement and the payout list at once, so
 * each write drops everything financial and lets the server say what is true.
 */
function useFinancialMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: vendorKeys.all }),
  });
}

/**
 * Ask to be paid.
 *
 * The key is made ONCE when the confirmation opens (`newIdempotencyKey`) and
 * reused for every press inside it. `duplicate` says the server recognised the
 * key and answered with the payout it had already created.
 */
export const useRequestSellerPayout = () =>
  useFinancialMutation((input: { idempotencyKey: string }) =>
    api.post<{ payout: SellerPayout; duplicate: boolean }>(ROUTES.payouts, {
      idempotencyKey: input.idempotencyKey,
    }),
  );

/**
 * Save bank details.
 *
 * The account number goes to the server over TLS and on to the payout
 * provider; the response carries only the masked form. Nothing in this app
 * keeps it — the form drops it the moment the request succeeds.
 */
export const useSetSellerDestination = () =>
  useFinancialMutation((input: DestinationInput) =>
    api.put<{ destination: PayoutDestination }>(ROUTES.destination, input),
  );
