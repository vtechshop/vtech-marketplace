import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  RETAIL REPLACEMENT REQUESTS — customer, seller and administrator screens
 * ==========================================================================
 *
 * The real screens, the real hooks and the real API client, against a
 * stand-in server that answers as docs/REPLACEMENTS_API.md says the real one
 * does. What the server decides — whether a line may be requested, the
 * deadline, the next statuses — is what the screens show; their own checks
 * only stop a request the server would refuse anyway.
 */

// The first screen mounted loads the whole order screen module graph.
jest.setTimeout(30_000);

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockParams: Record<string, string> = {};
const mockAuth: { user: { id: string; roles: string[]; permissions: string[] } } = {
  user: { id: 'u1', roles: ['CUSTOMER'], permissions: [] },
};

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack }),
    useLocalSearchParams: () => mockParams,
    usePathname: () => '/test',
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ isAuthenticated: true, isRestoring: false, user: mockAuth.user }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import OrderScreen from '../app/order/[id]';
import RequestReplacementScreen from '../app/account/replacement/new';
import VendorReplacementScreen from '../app/vendor/replacement/[id]';
import AdminReplacementScreen from '../app/admin/replacement/[id]';
import { toAppRoute } from '../src/features/notifications/notificationRoutes';
import {
  REPLACEMENT_REASON_LABELS,
  REPLACEMENT_STATUS_LABELS,
  istDate,
  windowUntilText,
} from '../src/features/replacements/replacementDisplay';
/* eslint-enable import/first */

const API = 'https://api.test.example/api/v1';
const WINDOW_END = '2026-12-08T18:29:59.999Z'; // 8 Dec 2026, 23:59:59.999 IST

const order = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderNumber: 'ORD-TEST-0001',
  status: 'DELIVERED',
  paymentStatus: 'VERIFIED',
  channel: 'B2C',
  payment: { method: 'UPI', collectedAt: null },
  items: [
    {
      id: 'l1', productId: 'p1', name: 'Glass jar 1L', sku: 'JAR-1L', brand: null, image: null, unit: null,
      quantity: 2, unitPrice: 19900, lineSubtotal: 39800, taxAmount: 0, lineTotal: 39800,
    },
    {
      id: 'l2', productId: 'p2', name: 'Steel lid', sku: 'LID-1', brand: null, image: null, unit: null,
      quantity: 1, unitPrice: 9900, lineSubtotal: 9900, taxAmount: 0, lineTotal: 9900,
    },
  ],
  itemCount: 2,
  totalQuantity: 3,
  totals: { subtotal: 49700, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 49700 },
  placedAt: '2026-11-28T09:12:00.000Z',
  cancelledAt: null,
  cancellationReason: null,
  customerNote: null,
  shippingAddress: null,
  timeline: [{ status: 'DELIVERED', at: '2026-12-01T13:00:00.000Z' }],
  stockReserved: true,
  fulfillment: { shipmentCount: 1, shippedAt: '2026-11-30T09:12:00.000Z', deliveredAt: '2026-12-01T13:00:00.000Z' },
  disputeId: null,
  refundedAmount: 0,
  ...overrides,
});

const openBlock = (overrides: Record<string, unknown> = {}) => ({
  windowEndsAt: WINDOW_END,
  expired: false,
  eligibleNow: true,
  notAllowedReason: null,
  photoUpload: { available: false, maxPhotos: 5 },
  items: [
    { itemId: 'l1', canRequest: true, requestId: null, status: null, notAllowedReason: null },
    { itemId: 'l2', canRequest: false, requestId: 'r2', status: 'UNDER_REVIEW', notAllowedReason: 'ALREADY_REQUESTED' },
  ],
  ...overrides,
});

const replacement = (overrides: Record<string, unknown> = {}) => ({
  id: 'r1',
  requestNumber: 'RPL-261202-1A2B3C4D',
  orderId: 'o1',
  orderNumber: 'ORD-TEST-0001',
  itemId: 'l1',
  product: { id: 'p1', name: 'Glass jar 1L', sku: 'JAR-1L', image: null },
  quantity: 1,
  reason: 'DAMAGED',
  description: 'The glass jar arrived cracked and leaking.',
  evidence: [],
  status: 'REQUESTED',
  isActive: true,
  rejectionReason: null,
  deliveredAt: '2026-12-01T13:00:00.000Z',
  windowEndsAt: WINDOW_END,
  history: [{ status: 'REQUESTED', at: '2026-12-02T05:00:00.000Z', byType: 'CUSTOMER', note: null, reason: null }],
  allowedTransitions: ['UNDER_REVIEW', 'APPROVED', 'REJECTED'],
  closedAt: null,
  createdAt: '2026-12-02T05:00:00.000Z',
  updatedAt: '2026-12-02T05:00:00.000Z',
  ...overrides,
});

type Reply = { status: number; body: unknown };
const ok = (data: unknown, status = 200): Reply => ({ status, body: { success: true, message: 'ok', data } });
const fail = (status: number, message: string, code: string, errors?: unknown[]): Reply => ({
  status,
  body: { success: false, message, code, ...(errors ? { errors } : {}) },
});

let server: {
  order: ReturnType<typeof order>;
  block: unknown;
  create: Reply;
  detail: ReturnType<typeof replacement>;
  change: Reply | ((body: Record<string, unknown>) => Reply);
  requests: { method: string; path: string; body: Record<string, unknown> | null }[];
};

const respond = ({ status, body }: Reply) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init?: { method?: string; body?: unknown }) => {
  const path = String(url).replace(API, '').split('?')[0];
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  server.requests.push({ method, path, body });

  if (path === '/customer/orders/o1' && method === 'GET') {
    return respond(ok({ order: server.order, canCancel: false, canConfirmDelivery: false, replacement: server.block }));
  }
  if (path === '/customer/orders/o1/invoices') return respond(ok({ available: false, reason: null, invoices: [] }));
  if (path === '/customer/orders/o1/replacements' && method === 'POST') return respond(server.create);
  if ((path === '/vendor/replacements/r1' || path === '/admin/replacements/r1') && method === 'GET') {
    return respond(ok({ replacement: server.detail }));
  }
  if ((path === '/vendor/replacements/r1/status' || path === '/admin/replacements/r1/status') && method === 'POST') {
    return respond(typeof server.change === 'function' ? server.change(body ?? {}) : server.change);
  }
  return respond({ status: 404, body: { success: false, message: `no route for ${method} ${path}` } });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockBack.mockClear();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockAuth.user = { id: 'u1', roles: ['CUSTOMER'], permissions: [] };
  server = {
    order: order(),
    block: openBlock(),
    create: ok({ replacement: replacement() }, 201),
    detail: replacement(),
    change: ok({ replacement: replacement() }),
    requests: [],
  };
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

const mount = async (element: React.ReactElement) => {
  view = await render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
};

const posts = (suffix: string) => server.requests.filter((entry) => entry.method === 'POST' && entry.path.endsWith(suffix));

/* ========================================================================== *
 * The order
 * ========================================================================== */

describe('the customer’s order', () => {
  beforeEach(() => {
    mockParams.id = 'o1';
  });

  it('an eligible line offers "Request replacement" with the deadline in Indian time', async () => {
    await mount(<OrderScreen />);
    expect(await screen.findByTestId('request-replacement-l1')).toBeTruthy();
    expect(screen.getByText('Request replacement')).toBeTruthy();
    expect(screen.getByTestId('replacement-window-l1').props.children).toBe('Replacement available until 8 Dec 2026');

    await fireEvent.press(screen.getByTestId('request-replacement-l1'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/account/replacement/new',
      params: { orderId: 'o1', itemId: 'l1' },
    });
  });

  it('a line that already has a request shows its status and links to it, with no button', async () => {
    await mount(<OrderScreen />);
    await screen.findByTestId('request-replacement-l1');
    expect(screen.queryByTestId('request-replacement-l2')).toBeNull();
    expect(screen.getByText('Under review')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('replacement-line-open-l2'));
    expect(mockPush).toHaveBeenCalledWith('/account/replacement/r2');
  });

  it('when the window has closed, says so in plain words and offers no button', async () => {
    server.block = openBlock({
      expired: true,
      eligibleNow: false,
      notAllowedReason: 'WINDOW_EXPIRED',
      items: [
        { itemId: 'l1', canRequest: false, requestId: null, status: null, notAllowedReason: 'WINDOW_EXPIRED' },
        { itemId: 'l2', canRequest: false, requestId: null, status: null, notAllowedReason: 'WINDOW_EXPIRED' },
      ],
    });
    await mount(<OrderScreen />);
    expect(await screen.findByText('The 7-day replacement window for this order has closed.')).toBeTruthy();
    expect(screen.queryByTestId('request-replacement-l1')).toBeNull();
    expect(screen.queryByTestId('request-replacement-l2')).toBeNull();
  });

  it('a wholesale order shows nothing about replacements (`replacement` is null)', async () => {
    server.order = order({ channel: 'B2B' });
    server.block = null;
    await mount(<OrderScreen />);
    await waitFor(() => expect(server.requests.some((entry) => entry.path === '/customer/orders/o1')).toBe(true));
    expect(screen.queryByText('Request replacement')).toBeNull();
    expect(screen.queryByTestId('replacement-not-allowed')).toBeNull();
  });

  it('a retail order from a server without the block shows nothing either', async () => {
    server.block = undefined;
    await mount(<OrderScreen />);
    await screen.findByTestId('order-status');
    expect(screen.queryByText('Request replacement')).toBeNull();
    expect(screen.queryByTestId('replacement-not-allowed')).toBeNull();
  });
});

/* ========================================================================== *
 * The form
 * ========================================================================== */

describe('the request form', () => {
  beforeEach(() => {
    mockParams.orderId = 'o1';
    mockParams.itemId = 'l1';
  });

  const choose = async (field: string, value: string) => {
    await fireEvent.press(screen.getByTestId(field));
    await fireEvent.press(await screen.findByTestId(`${field}-option-${value}`));
  };

  it('checks reason and description before sending anything', async () => {
    await mount(<RequestReplacementScreen />);
    await fireEvent.press(await screen.findByTestId('replacement-submit'));

    // The Select's placeholder, and the error under it.
    expect(screen.getAllByText('Choose a reason')).toHaveLength(2);
    expect(screen.getByText('Description is required')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('replacement-description'), 'Cracked');
    await fireEvent.press(screen.getByTestId('replacement-submit'));
    expect(screen.getByText('Description must be at least 10 characters')).toBeTruthy();
    expect(posts('/replacements')).toHaveLength(0);
  });

  it('quantity is offered only up to what was ordered, and only when more than one was', async () => {
    await mount(<RequestReplacementScreen />);
    await fireEvent.press(await screen.findByTestId('replacement-quantity'));
    expect(await screen.findByTestId('replacement-quantity-option-2')).toBeTruthy();
    expect(screen.queryByTestId('replacement-quantity-option-3')).toBeNull();
    await view?.unmount();

    mockParams.itemId = 'l2';
    server.block = openBlock({
      items: [
        { itemId: 'l1', canRequest: true, requestId: null, status: null, notAllowedReason: null },
        { itemId: 'l2', canRequest: true, requestId: null, status: null, notAllowedReason: null },
      ],
    });
    client.clear();
    await mount(<RequestReplacementScreen />);
    await screen.findByTestId('replacement-submit');
    expect(screen.queryByTestId('replacement-quantity')).toBeNull();
  });

  it('with photo storage off: says so, offers no picker, and sends the request without photos', async () => {
    await mount(<RequestReplacementScreen />);
    expect(
      await screen.findByText('Photo upload is not available yet. You can still send your request without photos.'),
    ).toBeTruthy();
    expect(screen.queryByTestId('replacement-photos-library')).toBeNull();
    expect(screen.getByText('Return & Replacement Policy')).toBeTruthy();

    await choose('replacement-quantity', '2');
    await choose('replacement-reason', 'DAMAGED');
    await fireEvent.changeText(
      screen.getByTestId('replacement-description'),
      '  The glass jar arrived cracked and leaking.  ',
    );
    expect(screen.getByText('Send request')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('replacement-submit'));

    expect(await screen.findByText('Replacement request sent. The seller will review it.')).toBeTruthy();
    expect(posts('/customer/orders/o1/replacements')).toEqual([
      {
        method: 'POST',
        path: '/customer/orders/o1/replacements',
        body: {
          itemId: 'l1',
          quantity: 2,
          reason: 'DAMAGED',
          description: 'The glass jar arrived cracked and leaking.',
          evidence: [],
        },
      },
    ]);

    await fireEvent.press(screen.getByTestId('replacement-success-open'));
    expect(mockReplace).toHaveBeenCalledWith('/account/replacement/r1');
  });

  it('offers the photo picker when the server says storage is on', async () => {
    server.block = openBlock({ photoUpload: { available: true, maxPhotos: 5 } });
    await mount(<RequestReplacementScreen />);
    expect(await screen.findByTestId('replacement-photos-library')).toBeTruthy();
    expect(screen.getByText('Optional. Up to 5 photos of the problem.')).toBeTruthy();
    expect(screen.queryByTestId('replacement-photos-unavailable')).toBeNull();
  });

  it('shows a 409 beside the item, in the server’s words', async () => {
    server.create = fail(409, 'A replacement has already been requested for this item.', 'REPLACEMENT_ALREADY_REQUESTED', [
      { field: 'notAllowedReason', message: 'ALREADY_REQUESTED' },
    ]);
    await mount(<RequestReplacementScreen />);
    await screen.findByTestId('replacement-submit');
    await choose('replacement-reason', 'DEFECTIVE');
    await fireEvent.changeText(screen.getByTestId('replacement-description'), 'It does not switch on at all.');
    await fireEvent.press(screen.getByTestId('replacement-submit'));

    const inline = await screen.findByTestId('replacement-item-error');
    expect(inline.props.children).toBe('A replacement has already been requested for this item.');
    expect(screen.queryByTestId('replacement-success')).toBeNull();
    expect(screen.queryByTestId('replacement-form-error')).toBeNull();
  });

  it('shows a 422 beside the field it names', async () => {
    server.create = fail(422, 'Request validation failed', 'VALIDATION_ERROR', [
      { field: 'body.quantity', message: 'You can request a replacement for at most 2 (the quantity delivered)' },
      { field: 'body.description', message: 'Description contains characters that are not allowed' },
    ]);
    await mount(<RequestReplacementScreen />);
    await screen.findByTestId('replacement-submit');
    await choose('replacement-reason', 'OTHER');
    await fireEvent.changeText(screen.getByTestId('replacement-description'), 'Something else is wrong with it.');
    await fireEvent.press(screen.getByTestId('replacement-submit'));

    expect(await screen.findByText('Description contains characters that are not allowed')).toBeTruthy();
    expect(screen.getByText('You can request a replacement for at most 2 (the quantity delivered)')).toBeTruthy();
    expect(screen.queryByTestId('replacement-form-error')).toBeNull();
  });

  it('a line that can no longer be requested says why instead of showing the form', async () => {
    server.block = openBlock({
      eligibleNow: false,
      notAllowedReason: 'DISPUTE_OPEN',
      items: [{ itemId: 'l1', canRequest: false, requestId: null, status: null, notAllowedReason: 'DISPUTE_OPEN' }],
    });
    await mount(<RequestReplacementScreen />);
    expect(await screen.findByText('This order has an open dispute, so a replacement cannot be requested.')).toBeTruthy();
    expect(screen.queryByTestId('replacement-submit')).toBeNull();
  });
});

/* ========================================================================== *
 * The seller's desk
 * ========================================================================== */

describe('the seller’s desk', () => {
  beforeEach(() => {
    mockParams.id = 'r1';
    mockAuth.user = { id: 's1', roles: ['VENDOR'], permissions: ['return:manage'] };
  });

  it('shows the request, and only the moves the server allows from its status', async () => {
    await mount(<VendorReplacementScreen />);
    expect(within(await screen.findByTestId('replacement-status')).getByText('Requested')).toBeTruthy();
    expect(screen.getByText('The glass jar arrived cracked and leaking.')).toBeTruthy();
    expect(screen.getByText('Damaged')).toBeTruthy();
    expect(screen.getByText('Delivered 1 Dec 2026 · requests accepted until 8 Dec 2026')).toBeTruthy();

    for (const status of ['UNDER_REVIEW', 'APPROVED', 'REJECTED']) {
      expect(screen.getByTestId(`replacement-action-${status}`)).toBeTruthy();
    }
    for (const status of ['PICKUP_SCHEDULED', 'REPLACEMENT_DISPATCHED', 'COMPLETED', 'REQUESTED']) {
      expect(screen.queryByTestId(`replacement-action-${status}`)).toBeNull();
    }
  });

  it('a final request offers no moves at all', async () => {
    server.detail = replacement({ status: 'COMPLETED', isActive: false, allowedTransitions: [] });
    await mount(<VendorReplacementScreen />);
    expect(await screen.findByTestId('replacement-no-actions')).toBeTruthy();
    expect(screen.queryByTestId(/^replacement-action-[A-Z_]+$/)).toBeNull();
  });

  it('Reject needs a reason before anything is sent', async () => {
    server.change = ok({ replacement: replacement({ status: 'REJECTED', allowedTransitions: [] }) });
    await mount(<VendorReplacementScreen />);
    await fireEvent.press(await screen.findByTestId('replacement-action-REJECTED'));
    await fireEvent.press(screen.getByTestId('replacement-confirm'));

    expect(screen.getByText('Give a reason for rejecting (at least 5 characters)')).toBeTruthy();
    expect(posts('/status')).toHaveLength(0);

    await fireEvent.changeText(screen.getByTestId('replacement-reject-reason'), 'The seal on the product is unbroken.');
    await fireEvent.press(screen.getByTestId('replacement-confirm'));
    await waitFor(() => expect(posts('/status')).toHaveLength(1));
    expect(posts('/status')[0]).toEqual({
      method: 'POST',
      path: '/vendor/replacements/r1/status',
      body: { status: 'REJECTED', reason: 'The seal on the product is unbroken.' },
    });
  });

  it('a seller’s note is optional', async () => {
    await mount(<VendorReplacementScreen />);
    await fireEvent.press(await screen.findByTestId('replacement-action-APPROVED'));
    await fireEvent.press(screen.getByTestId('replacement-confirm'));
    await waitFor(() => expect(posts('/status')).toHaveLength(1));
    expect(posts('/status')[0].body).toEqual({ status: 'APPROVED' });
  });

  it('when somebody else changed it first: says so, reads it again, and shows the moves that now apply', async () => {
    server.change = () => {
      server.detail = replacement({ status: 'APPROVED', allowedTransitions: ['PICKUP_SCHEDULED', 'REPLACEMENT_DISPATCHED'] });
      return fail(
        409,
        'This replacement request was just changed by someone else. Reload it and try again.',
        'REPLACEMENT_CHANGED_CONCURRENTLY',
      );
    };
    await mount(<VendorReplacementScreen />);
    await fireEvent.press(await screen.findByTestId('replacement-action-UNDER_REVIEW'));
    await fireEvent.press(screen.getByTestId('replacement-confirm'));

    expect(await screen.findByText('This request was just updated by someone else. Refreshing…')).toBeTruthy();
    expect(await screen.findByTestId('replacement-action-PICKUP_SCHEDULED')).toBeTruthy();
    expect(screen.queryByTestId('replacement-action-UNDER_REVIEW')).toBeNull();
    expect(
      server.requests.filter((entry) => entry.method === 'GET' && entry.path === '/vendor/replacements/r1').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('an account without return:manage is not shown the desk', async () => {
    mockAuth.user = { id: 's1', roles: ['VENDOR'], permissions: [] };
    await mount(<VendorReplacementScreen />);
    expect(screen.getByTestId('vendor-replacement-denied')).toBeTruthy();
    expect(server.requests).toHaveLength(0);
  });
});

/* ========================================================================== *
 * The administrator's desk
 * ========================================================================== */

describe('the administrator’s desk', () => {
  beforeEach(() => {
    mockParams.id = 'r1';
    mockAuth.user = {
      id: 'a1',
      roles: ['ADMIN'],
      permissions: ['admin:panel:access', 'order:read:any', 'dispute:manage'],
    };
    server.detail = replacement({
      status: 'REJECTED',
      isActive: false,
      rejectionReason: 'Seal unbroken.',
      allowedTransitions: ['UNDER_REVIEW', 'APPROVED'],
      buyerId: 'b1',
      sellerId: 's1',
    });
  });

  it('every change needs a note of at least 5 characters', async () => {
    await mount(<AdminReplacementScreen />);
    expect(await screen.findByText('Status changes here are an override and always need a note.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('replacement-action-APPROVED'));
    await fireEvent.press(screen.getByTestId('replacement-confirm'));
    expect(screen.getByText('Note is required')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('replacement-note'), 'Ok');
    await fireEvent.press(screen.getByTestId('replacement-confirm'));
    expect(screen.getByText('Note must be at least 5 characters')).toBeTruthy();
    expect(posts('/status')).toHaveLength(0);

    await fireEvent.changeText(screen.getByTestId('replacement-note'), 'Courier report confirms damage in transit.');
    await fireEvent.press(screen.getByTestId('replacement-confirm'));
    await waitFor(() => expect(posts('/status')).toHaveLength(1));
    expect(posts('/status')[0]).toEqual({
      method: 'POST',
      path: '/admin/replacements/r1/status',
      body: { status: 'APPROVED', note: 'Courier report confirms damage in transit.' },
    });
  });

  it('without dispute:manage the request is read, not changed', async () => {
    mockAuth.user.permissions = ['admin:panel:access', 'order:read:any'];
    await mount(<AdminReplacementScreen />);
    expect(await screen.findByTestId('admin-replacement-read-only')).toBeTruthy();
    expect(screen.queryByTestId('replacement-action-APPROVED')).toBeNull();
  });
});

/* ========================================================================== *
 * Notification links, labels
 * ========================================================================== */

describe('notification links', () => {
  const ID = '507f1f77bcf86cd799439011';

  it.each([
    [`/vendor/replacements/${ID}`, `/vendor/replacement/${ID}`],
    [`/admin/replacements/${ID}`, `/admin/replacement/${ID}`],
    [`/orders/${ID}`, `/order/${ID}`],
    ['/vendor/replacements', '/vendor/replacements'],
    ['/admin/replacements', '/admin/replacements'],
  ])('%s opens %s', (link, route) => {
    expect(toAppRoute(link)).toBe(route);
  });

  it.each([`/vendor/replacements/${ID}/status`, '/vendor/replacements/abc', `/admin/replacements/${ID}?x=1`])(
    '%s goes nowhere',
    (link) => {
      expect(toAppRoute(link)).toBeNull();
    },
  );
});

describe('the words', () => {
  // The shared UI spec, which the website uses too.
  it('status labels are the spec’s', () => {
    expect(REPLACEMENT_STATUS_LABELS).toEqual({
      REQUESTED: 'Requested',
      UNDER_REVIEW: 'Under review',
      APPROVED: 'Approved',
      REJECTED: 'Rejected',
      PICKUP_SCHEDULED: 'Pickup scheduled',
      REPLACEMENT_DISPATCHED: 'Replacement dispatched',
      COMPLETED: 'Completed',
    });
  });

  it('reason labels cover exactly the server’s five codes', () => {
    expect(Object.keys(REPLACEMENT_REASON_LABELS).sort()).toEqual(
      ['DAMAGED', 'DEFECTIVE', 'MISSING_PARTS', 'OTHER', 'WRONG_ITEM'],
    );
  });

  it('dates are India’s calendar day, whatever the phone’s zone', () => {
    expect(windowUntilText(WINDOW_END)).toBe('Replacement available until 8 Dec 2026');
    // 00:10 IST on 2 Dec is still 1 Dec in UTC.
    expect(istDate('2026-12-01T18:40:00.000Z')).toBe('2 Dec 2026');
  });
});
