import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  AFFILIATE REGISTRATION AND STANDING — the website's Register.jsx and
 *  AffiliateDashboard.jsx
 * ==========================================================================
 *
 *   - "Affiliate" is offered on Create Account, and ONLY there. While a Super
 *     Admin has the programme closed it says registration is unavailable and
 *     cannot be submitted; while open, ONE request makes the account and the
 *     PENDING application together.
 *   - The affiliate screen offers no way to join. An applicant sees the status;
 *     a rejected one sees why; only an active affiliate sees a referral link;
 *     a suspended one keeps the earnings, read-only.
 *
 * The screens, hooks, API client and query cache are the app's own. The
 * server is the stand-in.
 */
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockSignUp = jest.fn();
const mockAuth = {
  isAuthenticated: true,
  isRestoring: false,
  user: {
    id: 'u1',
    firstName: 'Asha',
    roles: ['CUSTOMER'],
    permissions: [] as string[],
  },
  signUp: (input: unknown) => mockSignUp(input),
  refreshProfile: jest.fn(async () => {}),
};

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import RegisterScreen from '../app/(auth)/register';
import AffiliateHome from '../app/affiliate/index';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

let server: {
  open: boolean;
  registered: boolean;
  status: string;
  rejectionReason: string | null;
  requests: string[];
};

const profile = () => ({
  id: 'aff1',
  displayName: 'Asha Reviews',
  website: null,
  promotionMethod: null,
  referralCode: 'ASHA2026',
  referralUrl: server.status === 'ACTIVE' ? 'https://shop.example/api/v1/r/ASHA2026' : null,
  codeLocked: false,
  status: server.status,
  isActive: server.status === 'ACTIVE',
  commissionRateBasisPoints: null,
  b2bCommissionRateBasisPoints: null,
  eligibleChannels: ['B2C'],
  attributionWindowDays: 30,
  clickCount: 0,
  stats: {
    referrals: 0,
    conversions: 0,
    pendingAmount: 0,
    approvedAmount: 0,
    payableAmount: 0,
    paidAmount: 125000,
    reversedAmount: 0,
    lifetimeEarned: 125000,
    recomputedAt: null,
  },
  suspensionReason: server.status === 'SUSPENDED' ? 'Under review.' : null,
  rejectionReason: server.rejectionReason,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown) => json(200, { success: true, message: 'ok', data });

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(`${init?.method ?? 'GET'} ${path}`);

  if (path === '/auth/registration-options') return ok({ affiliateRegistrationOpen: server.open });
  if (path === '/affiliate/me') {
    return ok(server.registered ? { isRegistered: true, affiliate: profile() } : { isRegistered: false, affiliate: null });
  }
  if (path === '/affiliate/dashboard') {
    return ok({
      affiliate: profile(),
      effectiveRateBasisPoints: 500,
      holdDays: 7,
      attributionWindowDays: 30,
      recentReferrals: [],
      recentCommissions: [],
    });
  }
  return json(404, { success: false, message: `no route for ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const mount = async (element: React.ReactElement) => {
  view = await render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
};
const asked = (request: string) => server.requests.includes(request);

beforeEach(() => {
  mockReplace.mockClear();
  mockPush.mockClear();
  mockSignUp.mockReset();
  mockSignUp.mockResolvedValue(undefined);
  mockAuth.user.roles = ['CUSTOMER'];
  mockAuth.user.permissions = [];
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { open: false, registered: false, status: 'PENDING', rejectionReason: null, requests: [] };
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
});

/* ========================================================================== */

const fillIdentity = async () => {
  await fireEvent.changeText(screen.getByTestId('register-firstName'), 'Asha');
  await fireEvent.changeText(screen.getByTestId('register-lastName'), 'Kumar');
  await fireEvent.changeText(screen.getByTestId('register-email'), 'asha@example.test');
  await fireEvent.changeText(screen.getByTestId('register-password'), 'TestPass123');
  await fireEvent.changeText(screen.getByTestId('register-confirmPassword'), 'TestPass123');
};
const chooseAffiliate = async () => {
  await fireEvent.press(screen.getByTestId('register-role'));
  await fireEvent.press(screen.getByTestId('register-role-option-AFFILIATE'));
};

describe('Create Account — the only place to apply', () => {
  it('offers Affiliate, and while the programme is CLOSED says so and cannot be submitted', async () => {
    server.open = false;
    await mount(<RegisterScreen />);
    await fillIdentity();
    await chooseAffiliate();

    // The first screen of a run is the slowest to settle; give it room.
    await waitFor(() => expect(screen.getByText('Affiliate registration is currently unavailable')).toBeTruthy(), {
      timeout: 5000,
    });
    await waitFor(
      () => expect(screen.getByText(/We are not accepting affiliate applications right now/)).toBeTruthy(),
      { timeout: 5000 },
    );
    expect(screen.queryByTestId('register-displayName')).toBeNull();
    expect(screen.getByTestId('register-submit').props.accessibilityState?.disabled).toBe(true);

    await fireEvent.press(screen.getByTestId('register-submit'));
    expect(mockSignUp).not.toHaveBeenCalled();
  });

  it('while OPEN, sends ONE request: a customer account with its application', async () => {
    server.open = true;
    await mount(<RegisterScreen />);
    await fillIdentity();
    await chooseAffiliate();

    await waitFor(() => expect(screen.getByTestId('register-displayName')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('register-displayName'), 'Asha Reviews');
    await fireEvent.changeText(screen.getByTestId('register-website'), 'https://asha.example.test');
    await fireEvent.press(screen.getByTestId('register-submit'));

    await waitFor(() => expect(mockSignUp).toHaveBeenCalledTimes(1));
    expect(mockSignUp).toHaveBeenCalledWith({
      firstName: 'Asha',
      lastName: 'Kumar',
      email: 'asha@example.test',
      password: 'TestPass123',
      role: 'CUSTOMER',
      affiliateApplication: { displayName: 'Asha Reviews', website: 'https://asha.example.test' },
    });
    expect(mockReplace).toHaveBeenCalledWith('/affiliate');
    // No second "join" request anywhere.
    expect(server.requests.some((request) => request.includes('/affiliate/register'))).toBe(false);
  });

  it('checks the website like the server does, before sending anything', async () => {
    server.open = true;
    await mount(<RegisterScreen />);
    await fillIdentity();
    await chooseAffiliate();
    await waitFor(() => expect(screen.getByTestId('register-displayName')).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId('register-displayName'), 'Asha Reviews');
    await fireEvent.changeText(screen.getByTestId('register-website'), 'not a link');
    await fireEvent.press(screen.getByTestId('register-submit'));

    await waitFor(() => expect(screen.getByText(/Enter a full website address/)).toBeTruthy());
    expect(mockSignUp).not.toHaveBeenCalled();
  });
});

describe('the affiliate screen — status, never an invitation', () => {
  it('an account with no application is told so, and offered no form', async () => {
    server.registered = false;
    await mount(<AffiliateHome />);

    await waitFor(() => expect(screen.getByText('No affiliate account')).toBeTruthy());
    expect(screen.queryByText('Join the affiliate programme')).toBeNull();
    expect(screen.queryByTestId('affiliate-apply')).toBeNull();
    expect(asked('GET /affiliate/dashboard')).toBe(false);
  });

  it('an applicant sees the review notice, no link, and asks for no earnings', async () => {
    server.registered = true;
    server.status = 'PENDING';
    await mount(<AffiliateHome />);

    await waitFor(() => expect(screen.getByTestId('affiliate-pending')).toBeTruthy());
    expect(screen.queryByTestId('affiliate-referral-card')).toBeNull();
    expect(screen.queryByTestId('affiliate-all-commissions')).toBeNull();
    expect(asked('GET /affiliate/dashboard')).toBe(false);
  });

  it('a rejected applicant is told why', async () => {
    server.registered = true;
    server.status = 'REJECTED';
    server.rejectionReason = 'Website could not be verified';
    await mount(<AffiliateHome />);

    await waitFor(() => expect(screen.getByTestId('affiliate-rejected')).toBeTruthy());
    expect(screen.getByText('Website could not be verified')).toBeTruthy();
    expect(screen.queryByTestId('affiliate-referral-card')).toBeNull();
  });

  it('a suspended affiliate keeps the earnings, read-only, and has no link to share', async () => {
    server.registered = true;
    server.status = 'SUSPENDED';
    mockAuth.user.roles = ['CUSTOMER', 'AFFILIATE'];
    mockAuth.user.permissions = ['affiliate:commission:read:own', 'affiliate:payout:read:own'];
    await mount(<AffiliateHome />);

    await waitFor(() => expect(screen.getByTestId('affiliate-suspended')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('affiliate-earnings')).toBeTruthy());
    expect(screen.queryByTestId('affiliate-referral-card')).toBeNull();
    expect(screen.getByText(/Your earnings and payout history remain available to view/)).toBeTruthy();
  });

  it('an active affiliate has the link', async () => {
    server.registered = true;
    server.status = 'ACTIVE';
    mockAuth.user.roles = ['CUSTOMER', 'AFFILIATE'];
    mockAuth.user.permissions = ['affiliate:commission:read:own', 'affiliate:payout:read:own'];
    await mount(<AffiliateHome />);

    await waitFor(() => expect(screen.getByTestId('affiliate-referral-card')).toBeTruthy());
    expect(screen.getByTestId('referral-link').props.children).toBe('https://shop.example/api/v1/r/ASHA2026');
  });
});
