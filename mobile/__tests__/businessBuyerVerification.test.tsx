import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  BUSINESS BUYER VERIFICATION (Phase 3) — the website's Register.jsx,
 *  account/BusinessBuyer.jsx and BecomeBusinessBuyer.jsx
 * ==========================================================================
 *
 *   - While verification is required, "Business buyer" on Create Account asks
 *     for the legal name, GSTIN and PAN and sends ONE request: a customer
 *     account with a DRAFT application. While off, it is the old sign-up.
 *   - The account screen applies on the existing account, shows where the
 *     application stands and the administrator's reason, and resubmits.
 *   - The wholesale screens offer no one-tap upgrade while it is required.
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
    permissions: ['b2b:history:read:own'] as string[],
  },
  signUp: (input: unknown) => mockSignUp(input),
  refreshProfile: jest.fn(async () => {}),
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/components/vendor/SellerImagePicker', () => ({ SellerImagePicker: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import RegisterScreen from '../app/(auth)/register';
import BusinessBuyerScreen from '../app/account/business-buyer';
import { BecomeBusinessBuyer } from '../src/components/b2b/BecomeBusinessBuyer';
/* eslint-enable import/first */

const PAN = 'AAPFU0939F';
const GSTIN = '27AAPFU0939F1ZV';
const OTHER_PAN = 'ABCDE1234F';

/* ------------------------------------------------------------------ the stand-in server */

let server: {
  enforced: boolean;
  status: string | null;
  reason: string | null;
  requests: { method: string; path: string; body: unknown }[];
};

const application = () =>
  server.status
    ? {
        id: 'app1',
        status: server.status,
        legalName: 'Shankar Traders',
        gstin: GSTIN,
        pan: PAN,
        contactPerson: null,
        address: { line1: '12 Market Road', line2: null, city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'IN' },
        source: 'ACCOUNT',
        round: 1,
        submittedAt: null,
        decidedAt: null,
        decisionReason: server.reason,
        isLegacy: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: `2026-12-01T00:00:00.000Z#${server.status}`,
      }
    : null;

const ownView = () => ({
  application: application(),
  documents: [],
  requirements: {
    enforced: server.enforced,
    requiredDocumentTypes: ['PAN_CARD', 'GST_CERTIFICATE'],
    optionalDocumentTypes: ['UDYAM_CERTIFICATE'],
    acceptMaskedAadhaar: false,
    documentLabels: { PAN_CARD: 'PAN card', GST_CERTIFICATE: 'GST registration certificate', UDYAM_CERTIFICATE: 'Udyam' },
  },
  canStartNew: server.status === null,
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown, status = 200) => json(status, { success: true, message: 'ok', data });

const answer = async (url: unknown, init?: { method?: string; body?: unknown }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init?.method ?? 'GET';
  let body: unknown = null;
  try {
    body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  } catch {
    body = null;
  }
  server.requests.push({ method, path, body });

  if (path === '/auth/registration-options') {
    return ok({ affiliateRegistrationOpen: false, b2bVerificationRequired: server.enforced });
  }
  if (path === '/customer/b2b/application') {
    if (method === 'POST') {
      server.status = 'DRAFT';
      return ok(ownView(), 201);
    }
    if (method === 'PUT') return ok(ownView());
    return ok(ownView());
  }
  if (path === '/customer/b2b/application/submit' && method === 'POST') {
    server.status = 'PENDING';
    server.reason = null;
    return ok(ownView());
  }
  return json(404, { success: false, message: `no route for ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const mount = async (element: React.ReactElement) => {
  view = await render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
};
const sent = (method: string, path: string) => server.requests.filter((r) => r.method === method && r.path === path);

beforeEach(() => {
  mockReplace.mockClear();
  mockPush.mockClear();
  mockSignUp.mockReset();
  mockSignUp.mockResolvedValue(undefined);
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { enforced: true, status: null, reason: null, requests: [] };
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
const chooseBusinessBuyer = async () => {
  await fireEvent.press(screen.getByTestId('register-role'));
  await fireEvent.press(screen.getByTestId('register-role-option-B2B_BUYER'));
};

describe('Create Account — business buyer while verification is required', () => {
  it('sends ONE request: a customer account with its DRAFT application', async () => {
    await mount(<RegisterScreen />);
    await fillIdentity();
    await chooseBusinessBuyer();

    await waitFor(() => expect(screen.getByTestId('register-legalName')).toBeTruthy(), { timeout: 5000 });
    await fireEvent.changeText(screen.getByTestId('register-legalName'), 'Shankar Traders');
    await fireEvent.changeText(screen.getByTestId('register-gstin'), GSTIN);
    await fireEvent.changeText(screen.getByTestId('register-pan'), PAN);
    await fireEvent.press(screen.getByTestId('register-submit'));

    await waitFor(() => expect(mockSignUp).toHaveBeenCalledTimes(1));
    expect(mockSignUp).toHaveBeenCalledWith({
      firstName: 'Asha',
      lastName: 'Kumar',
      email: 'asha@example.test',
      password: 'TestPass123',
      role: 'B2B_BUYER',
      businessApplication: { legalName: 'Shankar Traders', gstin: GSTIN, pan: PAN },
    });
    expect(mockReplace).toHaveBeenCalledWith('/account/business-buyer');
  });

  it('refuses a GSTIN that does not belong to the PAN, before sending anything', async () => {
    await mount(<RegisterScreen />);
    await fillIdentity();
    await chooseBusinessBuyer();

    await waitFor(() => expect(screen.getByTestId('register-legalName')).toBeTruthy(), { timeout: 5000 });
    await fireEvent.changeText(screen.getByTestId('register-legalName'), 'Shankar Traders');
    await fireEvent.changeText(screen.getByTestId('register-gstin'), GSTIN);
    await fireEvent.changeText(screen.getByTestId('register-pan'), OTHER_PAN);
    await fireEvent.press(screen.getByTestId('register-submit'));

    await waitFor(() => expect(screen.getByText('The GSTIN does not belong to this PAN')).toBeTruthy());
    expect(mockSignUp).not.toHaveBeenCalled();
  });

  it('while verification is OFF, it is the old sign-up: no business fields', async () => {
    server.enforced = false;
    await mount(<RegisterScreen />);
    await fillIdentity();
    await chooseBusinessBuyer();

    await waitFor(() => expect(sent('GET', '/auth/registration-options').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('register-legalName')).toBeNull();
    await fireEvent.press(screen.getByTestId('register-submit'));

    await waitFor(() => expect(mockSignUp).toHaveBeenCalledTimes(1));
    expect(mockSignUp.mock.calls[0][0]).toMatchObject({ role: 'B2B_BUYER' });
    expect(mockSignUp.mock.calls[0][0]).not.toHaveProperty('businessApplication');
  });
});

describe('the account screen — apply on the account you already have', () => {
  it('with no application, offers the form and starts one with the details', async () => {
    await mount(<BusinessBuyerScreen />);
    await waitFor(() => expect(screen.getByTestId('business-buyer-legal-name')).toBeTruthy());
    expect(screen.queryByTestId('business-buyer-status')).toBeNull();

    await fireEvent.changeText(screen.getByTestId('business-buyer-legal-name'), 'Shankar Traders');
    await fireEvent.changeText(screen.getByTestId('business-buyer-gstin'), GSTIN);
    await fireEvent.changeText(screen.getByTestId('business-buyer-pan'), PAN);
    await fireEvent.changeText(screen.getByTestId('business-buyer-line1'), '12 Market Road');
    await fireEvent.changeText(screen.getByTestId('business-buyer-city'), 'Pune');
    await fireEvent.changeText(screen.getByTestId('business-buyer-state'), 'Maharashtra');
    await fireEvent.changeText(screen.getByTestId('business-buyer-pincode'), '411001');
    await fireEvent.press(screen.getByTestId('business-buyer-save'));

    await waitFor(() => expect(sent('POST', '/customer/b2b/application')).toHaveLength(1));
    expect(sent('POST', '/customer/b2b/application')[0].body).toMatchObject({
      legalName: 'Shankar Traders',
      gstin: GSTIN,
      pan: PAN,
      address: { line1: '12 Market Road', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
    });
    await waitFor(() => expect(screen.getByTestId('business-buyer-status')).toBeTruthy());
  });

  it('under review: shows the status and no form, no submit', async () => {
    server.status = 'PENDING';
    await mount(<BusinessBuyerScreen />);

    await waitFor(() => expect(screen.getByText('Your application is being reviewed')).toBeTruthy());
    expect(screen.getByText('Under review')).toBeTruthy();
    expect(screen.queryByTestId('business-buyer-legal-name')).toBeNull();
    expect(screen.queryByTestId('business-buyer-submit')).toBeNull();
  });

  it('changes requested: shows the reason, and resubmits the same application', async () => {
    server.status = 'CHANGES_REQUESTED';
    server.reason = 'The GST certificate is not readable.';
    await mount(<BusinessBuyerScreen />);

    await waitFor(() => expect(screen.getByText('The GST certificate is not readable.')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('business-buyer-submit'));

    await waitFor(() => expect(sent('POST', '/customer/b2b/application/submit')).toHaveLength(1));
    // The same application is updated, never a second one started.
    expect(sent('PUT', '/customer/b2b/application')).toHaveLength(1);
    expect(sent('POST', '/customer/b2b/application')).toHaveLength(0);
    await waitFor(() => expect(screen.getByText('Under review')).toBeTruthy());
  });
});

describe('the wholesale screens — no one-tap upgrade while verification is required', () => {
  it('says where the application stands and opens the account screen', async () => {
    server.status = 'PENDING';
    await mount(<BecomeBusinessBuyer />);

    await waitFor(() => expect(screen.getByTestId('b2b-verification-notice')).toBeTruthy());
    expect(screen.getByText('Your business buyer application is being reviewed')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('b2b-verification-open'));
    expect(mockPush).toHaveBeenCalledWith('/account/business-buyer');
    expect(sent('POST', '/customer/b2b/become-business-buyer')).toHaveLength(0);
  });
});
