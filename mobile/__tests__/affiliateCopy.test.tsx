import React from 'react';
import { Share } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  COPY YOUR REFERRAL LINK  (AFF-14) — `AffiliateDashboard.jsx` `ReferralCard`
 * ==========================================================================
 *
 * The website's referral card has a "Copy" button: it puts the referral link —
 * or the code, when the server has no link to give — on the clipboard, reads
 * "Copied" for two seconds, and stays "Copy" if the clipboard refused. The app
 * had only the share sheet.
 *
 * The affiliate's home screen, its hooks, the API client and the query cache
 * are the app's own. Two things are stand-ins, and only those two: the server
 * (two reads), and the clipboard — which is the phone's, not the app's. What
 * is asserted about the clipboard is what the app HANDED it, and what the app
 * did with its answer. That a phone then really holds the text, and that it
 * pastes into another app, is something only a phone can show.
 */
const mockPush = jest.fn();
const mockSetString = jest.fn<Promise<boolean>, [string]>();
const mockAuth = {
  isAuthenticated: true,
  isRestoring: false,
  user: {
    id: 'u1',
    firstName: 'Asha',
    roles: ['CUSTOMER', 'AFFILIATE'],
    permissions: ['affiliate:commission:read:own', 'affiliate:payout:read:own'],
  },
};

jest.mock('expo-clipboard', () => ({ setStringAsync: (text: string) => mockSetString(text) }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import AffiliateHome from '../app/affiliate/index';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

const LINK = 'https://shop.example/api/v1/r/ASHA2026';
const CODE = 'ASHA2026';

let server: { referralUrl: string | null; requests: string[] };

const profile = () => ({
  id: 'aff1',
  displayName: 'Asha Reviews',
  website: null,
  promotionMethod: null,
  referralCode: CODE,
  referralUrl: server.referralUrl,
  codeLocked: true,
  status: 'ACTIVE',
  isActive: true,
  commissionRateBasisPoints: 500,
  b2bCommissionRateBasisPoints: null,
  eligibleChannels: ['B2C'],
  attributionWindowDays: 30,
  clickCount: 12,
  stats: {
    referrals: 4,
    conversions: 2,
    pendingAmount: 0,
    approvedAmount: 0,
    payableAmount: 0,
    paidAmount: 0,
    reversedAmount: 0,
    lifetimeEarned: 0,
    recomputedAt: null,
  },
  suspensionReason: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(`${init?.method ?? 'GET'} ${path}`);

  if (path === '/affiliate/me') {
    return json(200, { success: true, message: 'ok', data: { isRegistered: true, affiliate: profile() } });
  }
  if (path === '/affiliate/dashboard') {
    return json(200, {
      success: true,
      message: 'ok',
      data: {
        affiliate: profile(),
        effectiveRateBasisPoints: 500,
        holdDays: 7,
        attributionWindowDays: 30,
        recentReferrals: [],
        recentCommissions: [],
      },
    });
  }
  return json(404, { success: false, message: `no route for ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const mount = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <AffiliateHome />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('affiliate-referral-card')).toBeTruthy());
};
const copyButton = () => screen.getByTestId('copy-referral');
/** What the button reads. */
const says = (text: string) => screen.queryAllByText(text).length > 0;
const later = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  mockPush.mockClear();
  mockSetString.mockReset();
  mockSetString.mockResolvedValue(true);
  mockAuth.isAuthenticated = true;
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { referralUrl: LINK, requests: [] };
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/* ========================================================================== */

describe('what is copied', () => {
  it('1 / 3 — the referral LINK, exactly as the server gave it', async () => {
    await mount();

    await fireEvent.press(copyButton());

    expect(mockSetString).toHaveBeenCalledTimes(1);
    expect(mockSetString).toHaveBeenCalledWith(LINK);
    // The same text that is on the screen.
    expect(screen.getByTestId('referral-link').props.children).toBe(LINK);
  });

  it('2 / 3 — the referral CODE when the server has no link to give', async () => {
    server.referralUrl = null;
    await mount();

    await fireEvent.press(copyButton());

    expect(mockSetString).toHaveBeenCalledTimes(1);
    expect(mockSetString).toHaveBeenCalledWith(CODE);
    expect(screen.queryByTestId('referral-link')).toBeNull();
    expect(screen.getByText('No public link is configured yet. Share the code — it works on its own.')).toBeTruthy();
  });

  it('9 — nothing is put together on the phone: a different link from the server is what is copied', async () => {
    // Not this app's address, not built from the code: whatever the server says.
    server.referralUrl = 'https://partners.example.org/go?c=ZZ9&utm=x';
    await mount();

    await fireEvent.press(copyButton());

    expect(mockSetString).toHaveBeenCalledWith('https://partners.example.org/go?c=ZZ9&utm=x');
    // No request is made to copy, and none to "make" a link.
    expect(server.requests.sort()).toEqual(['GET /affiliate/dashboard', 'GET /affiliate/me']);
  });
});

describe('what the button says', () => {
  it('reads "Copy" to begin with', async () => {
    await mount();

    expect(says('Copy')).toBe(true);
    expect(says('Copied')).toBe(false);
    expect(mockSetString).not.toHaveBeenCalled();
  });

  it('4 — "Copied" once the clipboard has taken it', async () => {
    await mount();

    await fireEvent.press(copyButton());

    await waitFor(() => expect(says('Copied')).toBe(true));
    expect(says('Copy')).toBe(false);
    expect(screen.getByTestId('copy-referral-status').props.children).toBe('Your link is on the clipboard.');
  });

  it('5 — and "Copy" again after two seconds, not before', async () => {
    await mount();
    await fireEvent.press(copyButton());
    await waitFor(() => expect(says('Copied')).toBe(true));

    await later(1_900);
    expect(says('Copied')).toBe(true);

    await later(200);
    expect(says('Copied')).toBe(false);
    expect(says('Copy')).toBe(true);
  });

  it('6 — a clipboard that REFUSES is not reported as a copy', async () => {
    mockSetString.mockResolvedValue(false);
    await mount();

    await fireEvent.press(copyButton());
    await later(50);

    expect(mockSetString).toHaveBeenCalledTimes(1);
    expect(says('Copied')).toBe(false);
    expect(says('Copy')).toBe(true);
    // The link is still there to be seen, selected, or shared.
    expect(screen.getByTestId('referral-link').props.children).toBe(LINK);
    expect(screen.getByTestId('referral-link').props.selectable).toBe(true);
  });

  it('6 — nor is a clipboard that fails outright, and the screen carries on', async () => {
    mockSetString.mockRejectedValue(new Error('Clipboard unavailable'));
    await mount();

    await fireEvent.press(copyButton());
    await later(50);

    expect(says('Copied')).toBe(false);
    expect(says('Copy')).toBe(true);
    expect(screen.getByTestId('referral-code').props.children).toBe(CODE);

    // It can be tried again.
    mockSetString.mockResolvedValue(true);
    await fireEvent.press(copyButton());
    await waitFor(() => expect(says('Copied')).toBe(true));
    expect(mockSetString).toHaveBeenCalledTimes(2);
  });

  it('copying again within the two seconds starts the two seconds again', async () => {
    await mount();
    await fireEvent.press(copyButton());
    await waitFor(() => expect(says('Copied')).toBe(true));

    await later(1_500);
    await fireEvent.press(copyButton());
    await later(1_500);
    // Three seconds after the first copy, but only 1.5 after the second.
    expect(says('Copied')).toBe(true);

    await later(600);
    expect(says('Copied')).toBe(false);
  });

  it('leaving within the two seconds cancels the wait — nothing is left running', async () => {
    const set = jest.spyOn(global, 'setTimeout');
    const clear = jest.spyOn(global, 'clearTimeout');
    await mount();
    await fireEvent.press(copyButton());
    await waitFor(() => expect(says('Copied')).toBe(true));

    // The one two-second wait this screen started.
    const waits = set.mock.results.filter((_result, index) => set.mock.calls[index][1] === 2000);
    expect(waits).toHaveLength(1);
    const wait = waits[0].value;

    await view!.unmount();
    view = null;

    expect(clear.mock.calls.some(([timer]) => timer === wait)).toBe(true);
  });
});

describe('one tap, one copy', () => {
  it('10 — a tap copies once', async () => {
    await mount();

    await fireEvent.press(copyButton());
    await later(50);

    expect(mockSetString).toHaveBeenCalledTimes(1);
  });

  it('10 — taps made while the copy is still being done do nothing', async () => {
    let finish: (placed: boolean) => void = () => undefined;
    mockSetString.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
    await mount();

    await fireEvent.press(copyButton());
    await fireEvent.press(copyButton());
    await fireEvent.press(copyButton());

    expect(mockSetString).toHaveBeenCalledTimes(1);
    expect(says('Copied')).toBe(false);

    await act(async () => finish(true));
    await waitFor(() => expect(says('Copied')).toBe(true));
  });
});

describe('everything else on the card', () => {
  it('7 — Share still opens the share sheet with the same value, and does not touch the clipboard', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    await mount();

    await fireEvent.press(screen.getByTestId('share-referral'));

    expect(share).toHaveBeenCalledWith({ message: LINK });
    expect(mockSetString).not.toHaveBeenCalled();
    expect(says('Copied')).toBe(false);
    expect(screen.getByText('Share your link')).toBeTruthy();
  });

  it('7 — with no link, Share shares the code and says so', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    server.referralUrl = null;
    await mount();

    await fireEvent.press(screen.getByTestId('share-referral'));

    expect(share).toHaveBeenCalledWith({ message: CODE });
    expect(screen.getByText('Share your code')).toBeTruthy();
  });

  it('8 — the card still shows the code, the link and the figures, and both can still be selected', async () => {
    await mount();

    expect(screen.getByText('Your referral link')).toBeTruthy();
    expect(screen.getByTestId('referral-code').props.children).toBe(CODE);
    expect(screen.getByTestId('referral-code').props.selectable).toBe(true);
    expect(screen.getByTestId('referral-link').props.selectable).toBe(true);
    expect(screen.getByTestId('referral-stats')).toBeTruthy();
    // It no longer tells anybody they must use the share sheet or hold the text to copy.
    expect(screen.queryByText(/choose Copy in the share sheet/)).toBeNull();
  });

  it('11 — copying goes nowhere, and the affiliate’s screen is read as before', async () => {
    await mount();

    await fireEvent.press(copyButton());
    await later(50);

    expect(mockPush).not.toHaveBeenCalled();
    expect(server.requests.sort()).toEqual(['GET /affiliate/dashboard', 'GET /affiliate/me']);
  });
});
