import React from 'react';
import { Linking } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  INVOICES ON THE PHONE — the website's, from the same endpoints
 * ==========================================================================
 *
 * The real order screen, the real hooks and the real API client, against a
 * stand-in server. What the server says is what the screen says: the invoice
 * when there is one, its reason when there is not yet, its error when it fails.
 * Opening the PDF asks the server for a five-minute link and hands that link to
 * the phone — no file is downloaded by the app, no package beyond React Native.
 */

const mockPush = jest.fn();
const mockParams: { id: string } = { id: 'o1' };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => mockParams,
    usePathname: () => '/order/o1',
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ isAuthenticated: true, isRestoring: false, user: { id: 'u1', roles: ['CUSTOMER'], permissions: [] } }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import OrderScreen from '../app/order/[id]';
import { OrderInvoices } from '../src/components/OrderInvoices';
import { useSellerInvoice } from '../src/features/invoices/useInvoices';
import { ENDPOINTS } from '../src/api/endpoints';
/* eslint-enable import/first */

const API = 'https://api.test.example/api/v1';

const order = (status: string) => ({
  id: 'o1',
  orderNumber: 'ORD-TEST-0001',
  status,
  paymentStatus: 'VERIFIED',
  channel: 'B2C',
  payment: { method: 'UPI', collectedAt: null },
  items: [
    {
      id: 'l1', productId: 'p1', name: 'ProDrill 18V', sku: 'AUD-A-DRILL-01', brand: 'ProDrill', image: null, unit: null,
      quantity: 1, unitPrice: 549900, lineSubtotal: 549900, taxAmount: 98982, lineTotal: 648882,
    },
  ],
  itemCount: 1,
  totalQuantity: 1,
  totals: { subtotal: 549900, taxTotal: 98982, deliveryTotal: 0, discountTotal: 0, grandTotal: 648882 },
  placedAt: '2026-10-18T09:12:00.000Z',
  cancelledAt: null,
  cancellationReason: null,
  customerNote: null,
  shippingAddress: { recipientName: 'Chitra Kumar', line1: '45 Lake View Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600040' },
  timeline: [{ status, at: '2026-10-19T09:12:00.000Z' }],
  stockReserved: false,
  fulfillment: { shipmentCount: 1, shippedAt: '2026-10-19T09:12:00.000Z', deliveredAt: null },
  disputeId: null,
  refundedAmount: 0,
});

const invoice = {
  id: 'inv1',
  invoiceNumber: 'INV/26-27/000042',
  issuedAt: '2026-10-21T06:30:00.000Z',
  orderNumber: 'ORD-TEST-0001',
  seller: { businessName: 'Audit Vendor A Industries', gstNumber: '33AUDTS4066Z1Z5' },
  lineCount: 1,
  totals: { subtotal: 549900, taxTotal: 98982, deliveryTotal: 0, discountTotal: 0, grandTotal: 648882 },
  sharedOrder: false,
};

let server: {
  status: string;
  invoices: { status: number; body: unknown };
  link: { status: number; body: unknown };
  requests: string[];
};

const ok = (data: unknown) => ({ status: 200, body: { success: true, message: 'ok', data } });
const respond = ({ status, body }: { status: number; body: unknown }) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown) => {
  const path = String(url).replace(API, '');
  server.requests.push(path);
  if (path === '/customer/orders/o1') return respond(ok({ order: order(server.status), canCancel: false, canConfirmDelivery: false }));
  if (path === '/customer/orders/o1/invoices') return respond(server.invoices);
  if (path === '/customer/orders/o1/invoices/inv1/link') return respond(server.link);
  if (path === '/vendor/b2b/orders/o1/invoice') return respond(ok({ available: true, reason: null, invoice }));
  if (path === '/vendor/b2b/orders/o1/invoice/link') return respond(server.link);
  return respond({ status: 404, body: { success: false, message: `no route for ${path}` } });
};

const LINK = { path: '/invoices/file?token=t0k3n', downloadPath: '/invoices/file?token=t0k3n&download=1', expiresAt: '2026-10-21T06:35:00.000Z' };

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;
let openURL: jest.SpyInstance;

beforeEach(() => {
  mockPush.mockClear();
  server = {
    status: 'SHIPPED',
    invoices: ok({ available: true, reason: null, invoices: [invoice] }),
    link: ok(LINK),
    requests: [],
  };
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
  openURL.mockRestore();
});

const mountOrder = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <OrderScreen />
    </QueryClientProvider>,
  );
};

describe('the invoice on a customer\'s order', () => {
  it('a shipped order shows its invoice, as the server issued it', async () => {
    await mountOrder();
    // The order first, then its invoice: two answers, waited for one at a time.
    await screen.findByTestId('order-status');
    expect(await screen.findByText('INV/26-27/000042')).toBeTruthy();
    expect(screen.getByText('Audit Vendor A Industries · GSTIN 33AUDTS4066Z1Z5')).toBeTruthy();
    expect(server.requests).toContain('/customer/orders/o1/invoices');
  });

  it('"View invoice" asks for a link and opens it on the phone — the link, not the session', async () => {
    await mountOrder();
    await fireEvent.press(await screen.findByTestId('invoice-view'));

    await waitFor(() => expect(openURL).toHaveBeenCalledWith(`${API}/invoices/file?token=t0k3n`));
    expect(server.requests).toContain('/customer/orders/o1/invoices/inv1/link');
  });

  it('"Download PDF" opens the download form of the same link', async () => {
    await mountOrder();
    await fireEvent.press(await screen.findByTestId('invoice-download'));
    await waitFor(() => expect(openURL).toHaveBeenCalledWith(`${API}/invoices/file?token=t0k3n&download=1`));
  });

  it('can be opened again, and each time asks for a fresh link', async () => {
    await mountOrder();
    await fireEvent.press(await screen.findByTestId('invoice-view'));
    await waitFor(() => expect(openURL).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByTestId('invoice-view'));
    await waitFor(() => expect(openURL).toHaveBeenCalledTimes(2));
    expect(server.requests.filter((path) => path.endsWith('/link'))).toHaveLength(2);
  });

  it('before shipping, says why there is no invoice yet — the server\'s words', async () => {
    server.status = 'CONFIRMED';
    server.invoices = ok({ available: false, reason: 'The invoice is issued once the order has been shipped.', invoices: [] });
    await mountOrder();
    expect(await screen.findByText('The invoice is issued once the order has been shipped.')).toBeTruthy();
    expect(screen.queryByTestId('invoice-view')).toBeNull();
  });

  it('a failure to load says so, with the server\'s message, and can be retried', async () => {
    server.invoices = { status: 503, body: { success: false, message: 'Invoices are unavailable right now.' } };
    await mountOrder();
    expect(await screen.findByText('Invoices are unavailable right now.')).toBeTruthy();

    server.invoices = ok({ available: true, reason: null, invoices: [invoice] });
    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('INV/26-27/000042')).toBeTruthy();
  });

  it('a refused link is shown, and nothing is opened', async () => {
    server.link = { status: 404, body: { success: false, message: 'Invoice not found' } };
    await mountOrder();
    await fireEvent.press(await screen.findByTestId('invoice-view'));
    expect(await screen.findByTestId('invoice-open-error')).toBeTruthy();
    expect(screen.getByText('Invoice not found')).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });
});

function SellerInvoiceHarness() {
  const query = useSellerInvoice(ENDPOINTS.vendor.orderInvoice('o1'), 'o1');
  return (
    <OrderInvoices
      query={query}
      invoicesOf={(data) => [data.invoice]}
      linkPathFor={() => ENDPOINTS.vendor.orderInvoiceLink('o1')}
      note="Your invoice for your items on this order."
    />
  );
}

describe('the seller\'s own invoice', () => {
  it('comes from the seller route and opens through the seller\'s link', async () => {
    view = await render(
      <QueryClientProvider client={client}>
        <SellerInvoiceHarness />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('INV/26-27/000042')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('invoice-view'));
    await waitFor(() => expect(openURL).toHaveBeenCalledWith(`${API}/invoices/file?token=t0k3n`));
    expect(server.requests).toEqual(['/vendor/b2b/orders/o1/invoice', '/vendor/b2b/orders/o1/invoice/link']);
  });
});
