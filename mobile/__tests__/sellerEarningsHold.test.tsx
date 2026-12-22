import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  SELLER EARNINGS ON HOLD — the replacement window, said on the phone
 * ==========================================================================
 *
 * Retail earnings stay held until the customer's 7-day replacement window has
 * closed (plus a 15-minute margin), and while a replacement request is in
 * progress. The server says why and until when; the earnings screen shows:
 *
 *   Total earnings · Available · On hold · Next release (India time)
 *   the held amount split by reason
 *   each HELD statement entry's reason and expected release
 *
 * and an older server, which sends none of the new fields, still gets the
 * figures it always got. The screen, its hooks, the API client and a real query
 * cache are the app's; only the network is a stand-in.
 */
const mockAuth = {
  isAuthenticated: true,
  isRestoring: false,
  user: { id: 'u1', firstName: 'Asha', roles: ['CUSTOMER', 'VENDOR'], permissions: [] as string[] },
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  usePathname: () => '/vendor/settlements',
  useSegments: () => [],
  useFocusEffect: () => undefined,
  Stack: { Screen: () => null },
  Redirect: () => null,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { formatMoney } from '../src/lib/money';
import SellerSettlements from '../app/vendor/settlements';
import {
  HOLD_COPY,
  heldDescription,
  holdSplit,
  introText,
  nextReleaseText,
  splitDescription,
  statementHoldText,
} from '../src/features/vendor/holdDisplay';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ fixtures */

/** 12:15 am on 9 Dec 2026 in India — 6:45 pm on the 8th in UTC. */
const WINDOW_RELEASE = '2026-12-08T18:45:00.000Z';
/** Noon on 10 Dec 2026 in India. */
const PERIOD_RELEASE = '2026-12-10T06:30:00.000Z';

const OLD_TERMS = {
  platformFeeBasisPoints: 800,
  b2cFeeBasisPoints: 800,
  b2bFeeBasisPoints: 500,
  holdDays: 3,
  minimumPayoutAmount: 10000,
  payoutRequestsOpen: true,
};

const BALANCE = {
  currency: 'INR',
  held: 250000,
  payable: 120000,
  available: 120000,
  recoverable: 0,
  processing: 30000,
  lifetime: { gross: 900000, fees: 72000, reversed: 8000, paid: 400000, net: 820000 },
};

const NEW_EARNINGS = {
  balance: BALANCE,
  terms: { ...OLD_TERMS, replacementWindowDays: 7, releaseMarginMinutes: 15 },
  destination: null,
  hold: {
    total: 250000,
    nextReleaseAt: WINDOW_RELEASE,
    byReason: [
      { reason: 'HOLD_PERIOD', amount: 50000, entries: 1, nextReleaseAt: PERIOD_RELEASE },
      { reason: 'REPLACEMENT_REQUEST', amount: 60000, entries: 1, nextReleaseAt: null },
      { reason: 'REPLACEMENT_WINDOW', amount: 140000, entries: 2, nextReleaseAt: WINDOW_RELEASE },
    ],
  },
};

const OLD_EARNINGS = { balance: BALANCE, terms: OLD_TERMS, destination: null };

const entry = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'SELLER_EARNING',
  state,
  signedAmount: 70000,
  amount: 70000,
  direction: 'CREDIT',
  orderNumber: `ORD-${id}`,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...extra,
});

const NEW_STATEMENT = [
  entry('w1', 'HELD', { holdReason: 'REPLACEMENT_WINDOW', expectedReleaseAt: WINDOW_RELEASE }),
  entry('r1', 'HELD', { holdReason: 'REPLACEMENT_REQUEST', expectedReleaseAt: null }),
  entry('p1', 'HELD', { holdReason: 'HOLD_PERIOD', expectedReleaseAt: PERIOD_RELEASE }),
  entry('a1', 'PAYABLE', { holdReason: null, expectedReleaseAt: null }),
];
const OLD_STATEMENT = [entry('o1', 'HELD'), entry('o2', 'PAYABLE')];

/* ------------------------------------------------------------------ the stand-in server */

let server: { earnings: unknown; statement: unknown[] };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown, meta?: unknown) => json(200, { success: true, message: 'ok', data, ...(meta ? { meta } : {}) });
const page = (items: unknown[]) => ({ pagination: { page: 1, limit: 20, total: items.length, totalPages: 1, hasNextPage: false } });

const answer = async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  if (path === '/vendor/settlements/balance') return ok(server.earnings);
  if (path === '/vendor/settlements/history') return ok(server.statement, page(server.statement));
  if (path === '/vendor/payouts') return ok([], page([]));
  return json(404, { success: false, message: `no route for ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  server = { earnings: NEW_EARNINGS, statement: NEW_STATEMENT };
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
});

const loaded = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <SellerSettlements />
    </QueryClientProvider>,
  );
  await screen.findByTestId('balance-available');
};

// The whole settlements screen renders per test; under a full parallel run the
// first render can pass 5 s. Same allowance as the other screen suites.
jest.setTimeout(30_000);

/* ------------------------------------------------------------------ the helper */

describe('holdDisplay', () => {
  it('formats the next release as India date and time, or a dash', () => {
    expect(nextReleaseText({ nextReleaseAt: WINDOW_RELEASE })).toBe('9 Dec 2026, 12:15 am');
    expect(nextReleaseText({ nextReleaseAt: PERIOD_RELEASE })).toBe('10 Dec 2026, 12:00 pm');
    // A new year in India hours before it is one in UTC.
    expect(nextReleaseText({ nextReleaseAt: '2026-12-31T20:00:00.000Z' })).toBe('1 Jan 2027, 1:30 am');
    expect(nextReleaseText({ nextReleaseAt: null })).toBe('—');
    expect(nextReleaseText(undefined)).toBe('—');
    expect(nextReleaseText({ nextReleaseAt: 'not a date' })).toBe('—');
  });

  it('splits the hold by reason, known reasons in a fixed order, empty ones left out', () => {
    expect(
      holdSplit({
        byReason: [
          { reason: 'HOLD_PERIOD', amount: 500, entries: 1, nextReleaseAt: PERIOD_RELEASE },
          { reason: 'REPLACEMENT_REQUEST', amount: 0, entries: 0, nextReleaseAt: null },
          { reason: 'SOMETHING_NEW', amount: 100, entries: 1, nextReleaseAt: null },
          { reason: 'REPLACEMENT_WINDOW', amount: 700, entries: 2, nextReleaseAt: WINDOW_RELEASE },
        ],
      }).map(({ reason, label, amount }) => [reason, label, amount]),
    ).toEqual([
      ['REPLACEMENT_WINDOW', 'Replacement window open', 700],
      ['HOLD_PERIOD', 'Hold period', 500],
      ['SOMETHING_NEW', 'SOMETHING_NEW', 100],
    ]);
    expect(holdSplit(undefined)).toEqual([]);
    expect(holdSplit({ total: 0, nextReleaseAt: null } as never)).toEqual([]);
  });

  it('words each reason on a held statement entry', () => {
    expect(statementHoldText({ state: 'HELD', holdReason: 'REPLACEMENT_WINDOW', expectedReleaseAt: WINDOW_RELEASE })).toBe(
      'On hold until 9 Dec 2026, 12:15 am — replacement window open',
    );
    expect(statementHoldText({ state: 'HELD', holdReason: 'REPLACEMENT_WINDOW', expectedReleaseAt: null })).toBe(
      'On hold — replacement window open',
    );
    expect(statementHoldText({ state: 'HELD', holdReason: 'REPLACEMENT_REQUEST', expectedReleaseAt: null })).toBe(
      'On hold — replacement request in progress',
    );
    expect(statementHoldText({ state: 'HELD', holdReason: 'HOLD_PERIOD', expectedReleaseAt: PERIOD_RELEASE })).toBe(
      'On hold until 10 Dec 2026, 12:00 pm',
    );
  });

  it('says nothing extra when not held, with no reason, or for an older server', () => {
    expect(statementHoldText({ state: 'PAYABLE', holdReason: 'REPLACEMENT_WINDOW', expectedReleaseAt: WINDOW_RELEASE })).toBeNull();
    expect(statementHoldText({ state: 'HELD', holdReason: null, expectedReleaseAt: null })).toBeNull();
    expect(statementHoldText({ state: 'HELD' })).toBeNull();
    expect(statementHoldText({ state: 'HELD', holdReason: 'HOLD_PERIOD', expectedReleaseAt: null })).toBeNull();
    expect(statementHoldText({ state: 'HELD', holdReason: 'SOMETHING_NEW', expectedReleaseAt: WINDOW_RELEASE })).toBeNull();
  });

  it('names the replacement window from the server, or the hold days of an older server', () => {
    expect(heldDescription({ replacementWindowDays: 7, holdDays: 0 })).toBe(
      'Earned, held until the 7-day replacement window closes.',
    );
    expect(heldDescription({ holdDays: 3 })).toBe('Earned, held until the 3-day replacement window closes.');
    expect(introText({ replacementWindowDays: 7, holdDays: 0 }, '8%')).toBe(
      'You earn when an order is delivered. We take 8% of the goods value, and the rest is yours after a 7-day replacement window.',
    );
    expect(splitDescription({ replacementWindowDays: 7, releaseMarginMinutes: 15 })).toBe(
      'Retail earnings are released 15 minutes after the 7-day replacement window closes, and stay on hold while a replacement request is in progress.',
    );
    expect(splitDescription({ holdDays: 7 })).toBe(
      'Retail earnings are released after the 7-day replacement window closes, and stay on hold while a replacement request is in progress.',
    );
  });
});

/* ------------------------------------------------------------------ the screen */

describe('the earnings screen', () => {
  it('shows total, available, on hold and the next release in India time', async () => {
    await loaded();

    expect(screen.getByTestId('balance-total')).toHaveTextContent(formatMoney(BALANCE.lifetime.net));
    expect(screen.getByText(HOLD_COPY.TOTAL_LABEL)).toBeTruthy();
    expect(screen.getByTestId('balance-available')).toHaveTextContent(formatMoney(BALANCE.available));
    expect(screen.getByText('Ready to pay out to your bank.')).toBeTruthy();
    expect(screen.getByTestId('balance-held')).toHaveTextContent(formatMoney(BALANCE.held));
    expect(screen.getByText('Earned, held until the 7-day replacement window closes.')).toBeTruthy();
    expect(screen.getByTestId('balance-next-release')).toHaveTextContent('9 Dec 2026, 12:15 am');
    expect(screen.getByText(HOLD_COPY.NEXT_RELEASE_LABEL)).toBeTruthy();
    // The two figures that were always there are still there.
    expect(screen.getByTestId('balance-processing')).toHaveTextContent(formatMoney(BALANCE.processing));
    expect(screen.getByTestId('balance-paid')).toHaveTextContent(formatMoney(BALANCE.lifetime.paid));
  });

  it('states the terms with the replacement window, never a return window', async () => {
    await loaded();
    expect(
      screen.getByText(
        'You earn when an order is delivered. We take 8% of the goods value, and the rest is yours after a 7-day replacement window.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/return window/i)).toBeNull();
  });

  it('splits the held amount by reason', async () => {
    await loaded();
    const split = screen.getByTestId('hold-split');
    expect(within(split).getByText('Why earnings are on hold')).toBeTruthy();
    expect(
      within(split).getByText(
        'Retail earnings are released 15 minutes after the 7-day replacement window closes, and stay on hold while a replacement request is in progress.',
      ),
    ).toBeTruthy();
    expect(within(split).getByText('Replacement window open')).toBeTruthy();
    expect(screen.getByTestId('hold-reason-REPLACEMENT_WINDOW')).toHaveTextContent(formatMoney(140000));
    expect(within(split).getByText('Replacement request in progress')).toBeTruthy();
    expect(screen.getByTestId('hold-reason-REPLACEMENT_REQUEST')).toHaveTextContent(formatMoney(60000));
    expect(within(split).getByText('Hold period')).toBeTruthy();
    expect(screen.getByTestId('hold-reason-HOLD_PERIOD')).toHaveTextContent(formatMoney(50000));
  });

  it('leaves a reason with nothing held out of the split', async () => {
    server.earnings = {
      ...NEW_EARNINGS,
      hold: {
        total: 140000,
        nextReleaseAt: null,
        byReason: [
          { reason: 'REPLACEMENT_WINDOW', amount: 140000, entries: 2, nextReleaseAt: null },
          { reason: 'HOLD_PERIOD', amount: 0, entries: 0, nextReleaseAt: null },
        ],
      },
    };
    await loaded();
    expect(screen.getByTestId('hold-reason-REPLACEMENT_WINDOW')).toBeTruthy();
    expect(screen.queryByTestId('hold-reason-HOLD_PERIOD')).toBeNull();
    // Nothing has a release date: a dash, not a blank or "Invalid Date".
    expect(screen.getByTestId('balance-next-release')).toHaveTextContent('—');
  });

  it('says why and until when each held statement entry is held', async () => {
    await loaded();
    expect(await screen.findByTestId('statement-hold-w1')).toHaveTextContent(
      'On hold until 9 Dec 2026, 12:15 am — replacement window open',
    );
    expect(screen.getByTestId('statement-hold-r1')).toHaveTextContent('On hold — replacement request in progress');
    expect(screen.getByTestId('statement-hold-p1')).toHaveTextContent('On hold until 10 Dec 2026, 12:00 pm');
    // An available entry is not on hold, and says nothing about it.
    expect(screen.getByTestId('statement-entry-a1')).toBeTruthy();
    expect(screen.queryByTestId('statement-hold-a1')).toBeNull();
  });

  it('an older server: the figures it always sent, and no split, next release or reasons', async () => {
    server.earnings = OLD_EARNINGS;
    server.statement = OLD_STATEMENT;
    await loaded();

    expect(screen.getByTestId('balance-total')).toHaveTextContent(formatMoney(BALANCE.lifetime.net));
    expect(screen.getByTestId('balance-available')).toHaveTextContent(formatMoney(BALANCE.available));
    expect(screen.getByTestId('balance-held')).toHaveTextContent(formatMoney(BALANCE.held));
    expect(screen.getByText('Earned, held until the 3-day replacement window closes.')).toBeTruthy();
    expect(screen.queryByTestId('balance-next-release')).toBeNull();
    expect(screen.queryByTestId('hold-split')).toBeNull();

    expect(await screen.findByTestId('statement-entry-o1')).toBeTruthy();
    expect(screen.queryByTestId('statement-hold-o1')).toBeNull();
    expect(screen.queryByText(/return window/i)).toBeNull();
  });
});
