import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  BILLING & INVOICE DETAILS ON A PHONE — the seller's screen, and the
 *  administrator's read-only view of it
 * ==========================================================================
 *
 * The screens, hooks, API client, query cache and the image picker's own
 * checks are the app's; only the phone's photo library is a stand-in (it hands
 * over one chosen file). The server is a stand-in behind the same endpoints
 * as the website, so what is SENT is what is checked.
 */
const mockPush = jest.fn();
const mockAuth: { user: Record<string, unknown> | null } = { user: null };
const mockParams: Record<string, string> = {};

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/vendor/billing',
    useLocalSearchParams: () => mockParams,
  };
});
jest.mock('expo-image', () => {
  const ReactLib = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: ({ testID }: { testID?: string }) => ReactLib.createElement(View, { testID }) };
});
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
const mockLibrary = jest.fn();
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: (...args: unknown[]) => mockLibrary(...args),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: false })),
}));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import SellerBillingScreen from '../app/vendor/billing';
import AdminSellerApplicationScreen from '../app/admin/seller/[id]';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

const GSTIN = '27AAPFU0939F1ZV';
const PAN = 'AAPFU0939F';

type Billing = {
  billingDetails: Record<string, unknown> | null;
  complete: boolean;
  registration: { businessName: string; gstNumber: string | null; panNumber: string | null; status: string };
};
type Sent = { method: string; path: string; body: unknown };

let server: { sent: Sent[]; billing: Billing; failLoad: boolean; refuseSave: boolean };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown) => json(200, { success: true, message: 'ok', data });

/** What the screen put into a multipart body, as appended (the test runtime's FormData stringifies RN file parts). */
const appended = new WeakMap<object, [string, unknown][]>();
const realAppend = FormData.prototype.append;
FormData.prototype.append = function append(this: FormData, name: string, value: unknown, ...rest: unknown[]) {
  appended.set(this, [...(appended.get(this) ?? []), [name, value]]);
  return (realAppend as (...args: unknown[]) => void).call(this, name, value, ...rest);
};
afterAll(() => {
  FormData.prototype.append = realAppend;
});

const details = (overrides: Record<string, unknown> = {}) => ({
  legalBusinessName: 'Acme Tools Private Limited',
  address: { line1: '12 MG Road', line2: null, city: 'Pune', state: 'Maharashtra', country: 'India', pincode: '411001' },
  invoiceEmail: 'billing@acme.example',
  invoicePhone: '+91 98765 43210',
  authorizedSignatoryName: 'Riya Sharma',
  logo: null,
  signature: null,
  updatedAt: '2026-10-20T10:00:00.000Z',
  ...overrides,
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init.method ?? 'GET';
  const body =
    typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? Object.fromEntries(appended.get(init.body as object) ?? []) : undefined;
  server.sent.push({ method, path, body });

  if (path === '/vendor/billing' && method === 'GET') {
    return server.failLoad ? json(503, { success: false, message: 'Billing is busy.' }) : ok(server.billing);
  }
  if (path === '/vendor/billing' && method === 'PUT') {
    if (server.refuseSave) {
      return json(422, {
        success: false,
        message: 'Request validation failed',
        errors: [
          { field: 'body.address.pincode', message: 'Enter a valid 6-digit pincode' },
          { field: 'body.invoiceEmail', message: 'Enter a valid invoice email' },
        ],
      });
    }
    const input = body as Record<string, unknown>;
    server.billing = { ...server.billing, complete: true, billingDetails: details({ ...input, updatedAt: '2026-10-21T10:00:00.000Z' }) };
    return ok(server.billing);
  }
  if (path === '/vendor/billing/logo' && method === 'PUT') {
    server.billing = {
      ...server.billing,
      billingDetails: { ...(server.billing.billingDetails ?? {}), logo: { url: 'https://cdn.test/logo.png', width: 300, height: 100 }, updatedAt: '2026-10-21T11:00:00.000Z' },
    };
    return ok(server.billing);
  }
  if (path === '/vendor/billing/signature' && method === 'DELETE') {
    server.billing = { ...server.billing, billingDetails: { ...(server.billing.billingDetails ?? {}), signature: null, updatedAt: '2026-10-21T12:00:00.000Z' } };
    return ok(server.billing);
  }
  if (path === '/admin/sellers/verifications/v1') {
    return ok({
      submission: { id: 'v1', round: 1, decision: null, submittedAt: '2026-10-20T10:00:00.000Z', reviewedAt: null, reviewNote: null, changesRequested: [], documentCount: 0 },
      submittedSnapshot: { gstNumber: GSTIN },
      seller: { id: 's1', businessName: 'Acme', sellerType: 'MANUFACTURER', contactPerson: 'Riya', businessPhone: null, address: null, sellingChannels: ['B2C'], status: 'UNDER_REVIEW' },
      documents: [],
    });
  }
  if (path === '/admin/sellers/s1/billing') {
    return ok({
      billingDetails: details({ signature: { present: true, previewUrl: 'https://signed.test/sig?expires=300', previewExpiresInSeconds: 300 } }),
      complete: true,
      registration: { businessName: 'Acme', gstNumber: GSTIN, panNumber: 'XXXXXX939F', status: 'UNDER_REVIEW' },
    });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const writes = () => server.sent.filter((request) => request.method !== 'GET');

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  mockPush.mockClear();
  mockLibrary.mockReset();
  server = {
    sent: [],
    billing: { billingDetails: null, complete: false, registration: { businessName: 'Acme', gstNumber: GSTIN, panNumber: PAN, status: 'APPROVED' } },
    failLoad: false,
    refuseSave: false,
  };
  mockAuth.user = { id: 'u1', firstName: 'Ava', roles: ['ADMIN'], permissions: ['admin:panel:access', 'seller:approve', 'seller:read:any'] };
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

const mount = async (node: React.ReactElement) => {
  view = await render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
};
const loaded = async () => {
  await mount(<SellerBillingScreen />);
  await screen.findByTestId('billing-form');
};
const fill = async (testID: string, value: string) => fireEvent.changeText(screen.getByTestId(testID), value);

describe('the seller’s billing screen', () => {
  it('shows GSTIN and PAN from the registration as text — there is no field to change them here', async () => {
    await loaded();
    expect(screen.getByTestId('billing-gstin')).toHaveTextContent(GSTIN);
    expect(screen.getByTestId('billing-pan')).toHaveTextContent(PAN);
    expect(screen.queryByLabelText(/GSTIN/)).toBeNull();
    expect(within(screen.getByTestId('billing-status')).getByText('Not set up yet')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('billing-edit-registration'));
    expect(mockPush).toHaveBeenCalledWith('/vendor/onboarding');
  });

  it('saves every field, and sends no GSTIN or PAN', async () => {
    await loaded();
    await fill('billing-legal-name', 'Acme Tools Private Limited');
    await fill('billing-line1', '12 MG Road');
    await fill('billing-city', 'Pune');
    await fill('billing-state', 'Maharashtra');
    await fill('billing-pincode', '411001');
    await fill('billing-email', 'billing@acme.example');
    await fill('billing-phone', '+91 98765 43210');
    await fill('billing-signatory', 'Riya Sharma');
    expect(screen.getByTestId('billing-preview-name')).toHaveTextContent('Acme Tools Private Limited');

    await fireEvent.press(screen.getByTestId('billing-save'));
    await screen.findByTestId('billing-saved');

    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: '/vendor/billing',
        body: {
          legalBusinessName: 'Acme Tools Private Limited',
          address: { line1: '12 MG Road', line2: '', city: 'Pune', state: 'Maharashtra', pincode: '411001', country: 'India' },
          invoiceEmail: 'billing@acme.example',
          // Typed as "+91 98765 43210"; sent as the 10 digits the server stores.
          invoicePhone: '9876543210',
          authorizedSignatoryName: 'Riya Sharma',
        },
      },
    ]);
    expect(within(screen.getByTestId('billing-status')).getByText('Complete')).toBeTruthy();
  });

  it('refuses an incomplete form before sending, beside each field (the server’s own rules)', async () => {
    await loaded();
    await fill('billing-pincode', '041001');
    await fill('billing-email', 'billing@acme.cpm');
    await fireEvent.press(screen.getByTestId('billing-save'));
    expect(await screen.findByText('Enter a valid 6-digit PIN code')).toBeTruthy();
    expect(screen.getByText('Check the email address. Did you mean billing@acme.com?')).toBeTruthy();
    expect(screen.getByText('Legal business name is required')).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it('shows the server’s refusal beside each field it is about', async () => {
    server.refuseSave = true;
    await loaded();
    await fill('billing-legal-name', 'Acme Tools Private Limited');
    await fill('billing-line1', '12 MG Road');
    await fill('billing-city', 'Pune');
    await fill('billing-state', 'Maharashtra');
    await fill('billing-pincode', '411001');
    await fill('billing-email', 'billing@acme.example');
    await fill('billing-phone', '9876543210');
    await fireEvent.press(screen.getByTestId('billing-save'));
    expect(await screen.findByText('Enter a valid 6-digit pincode')).toBeTruthy();
    expect(screen.getByText('Enter a valid invoice email')).toBeTruthy();
    expect(screen.queryByTestId('billing-saved')).toBeNull();
  });

  it('a logo: only PNG or JPEG within 2 MB is uploaded, as one multipart file', async () => {
    await loaded();

    mockLibrary.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///a.webp', fileName: 'a.webp', mimeType: 'image/webp', fileSize: 100 }] });
    await fireEvent.press(screen.getByTestId('billing-logo-picker-library'));
    expect(await screen.findByText('That file is not a PNG or JPEG image.')).toBeTruthy();

    mockLibrary.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///big.png', fileName: 'big.png', mimeType: 'image/png', fileSize: 3 * 1024 * 1024 }] });
    await fireEvent.press(screen.getByTestId('billing-logo-picker-library'));
    expect(await screen.findByText('That image is too large. Choose one of 2 MB or less.')).toBeTruthy();
    expect(writes()).toEqual([]);

    mockLibrary.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///logo.png', fileName: 'logo.png', mimeType: 'image/png', fileSize: 2048 }] });
    await fireEvent.press(screen.getByTestId('billing-logo-picker-library'));
    await screen.findByTestId('billing-logo-preview');
    expect(writes()).toEqual([
      { method: 'PUT', path: '/vendor/billing/logo', body: { file: { uri: 'file:///logo.png', name: 'logo.png', type: 'image/png' } } },
    ]);
  });

  it('a signature over 1 MB is refused before anything is sent', async () => {
    await loaded();
    mockLibrary.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///s.jpg', fileName: 's.jpg', mimeType: 'image/jpeg', fileSize: 1024 * 1024 + 1 }] });
    await fireEvent.press(screen.getByTestId('billing-signature-picker-library'));
    expect(await screen.findByText('That image is too large. Choose one of 1 MB or less.')).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it('removes the signature only after it is confirmed', async () => {
    server.billing = {
      ...server.billing,
      complete: true,
      billingDetails: details({ signature: { present: true, previewUrl: 'https://signed.test/sig?expires=300', previewExpiresInSeconds: 300 } }),
    };
    await loaded();
    expect(screen.getByTestId('billing-signature-preview')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('billing-signature-remove'));
    expect(writes()).toEqual([]);
    await fireEvent.press(within(screen.getByTestId('billing-signature-remove-dialog')).getByText('Remove'));
    await waitFor(() => expect(screen.queryByTestId('billing-signature-preview')).toBeNull());
    expect(writes()).toEqual([{ method: 'DELETE', path: '/vendor/billing/signature', body: undefined }]);
  });

  it('says so when the details cannot be loaded', async () => {
    server.failLoad = true;
    await mount(<SellerBillingScreen />);
    expect(await screen.findByTestId('billing-load-error')).toBeTruthy();
  });
});

describe('the administrator’s read-only view', () => {
  beforeEach(() => {
    mockParams.id = 'v1';
  });

  it('shows the billing details with PAN masked, and has nothing to edit them with', async () => {
    await mount(<AdminSellerApplicationScreen />);
    const panel = await screen.findByTestId('admin-seller-billing');
    await within(panel).findByText('Acme Tools Private Limited');
    expect(screen.getByTestId('admin-seller-billing-pan')).toHaveTextContent('XXXXXX939F');
    expect(within(panel).queryByText(PAN)).toBeNull();
    expect(within(panel).queryByTestId(/input|save/i)).toBeNull();
    expect(screen.getByTestId('admin-seller-billing-signature-view')).toBeTruthy();
    expect(server.sent.filter((request) => request.path.endsWith('/billing')).every((request) => request.method === 'GET')).toBe(true);
  });

  it('without the seller-reading permission, the panel is not shown and nothing is asked for', async () => {
    mockAuth.user = { id: 'u2', firstName: 'Rev', roles: ['ADMIN'], permissions: ['admin:panel:access', 'seller:approve'] };
    await mount(<AdminSellerApplicationScreen />);
    await screen.findByTestId('admin-seller-documents');
    expect(screen.queryByTestId('admin-seller-billing')).toBeNull();
    expect(server.sent.some((request) => request.path === '/admin/sellers/s1/billing')).toBe(false);
  });
});
