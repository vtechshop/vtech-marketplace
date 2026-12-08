import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  ONE LISTING UNDER REVIEW — when it was approved, on a phone
 * ==========================================================================
 *
 * The website's Admin Product Review shows "Approved" and "Approved at" for a
 * listing that is approved now, from the admin endpoint's `approvedAt` (the
 * latest PRODUCT_APPROVED audit row) — never who or how. The decision buttons
 * are for a listing awaiting review; an approval stays on the listing, a
 * rejection or a request for changes goes back to the queue.
 *
 * The screen, its hooks, the API client and the query cache are the app's
 * own; the server is a stand-in at the same `/admin/products/:id` endpoints.
 * It is the only source of the time: the screen never makes one up.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };
const mockBack = jest.fn();

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useLocalSearchParams: () => ({ id: 'p1' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: mockBack }),
    usePathname: () => '/admin/product/p1',
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import AdminProductReviewScreen from '../app/admin/product/[id]';
/* eslint-enable import/first */

type Sent = { method: string; path: string; body: unknown };

const APPROVED_AT = '2026-10-26T12:19:00.000Z';
/** The website's formatter: the same locale and fields, in this machine's time zone. */
const shown = (value: string) =>
  new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const product = (status: string) => ({
  id: 'p1',
  name: 'ProDrill 18V Cordless Drill',
  sku: 'AUD-A-DRILL-01',
  brand: 'ProLine',
  description: 'An 18 V cordless drill.',
  media: [],
  channels: ['B2C'],
  inventoryMode: 'SHARED',
  status,
  b2c: null,
  b2b: null,
});

let server: { sent: Sent[]; status: string; approvedAt: string | null; approvesAt: string; aiReview: unknown };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path, body });

  if (path === '/admin/products/p1' && method === 'GET') {
    return json(200, {
      success: true,
      message: 'Product',
      data: {
        product: product(server.status),
        readiness: [],
        seller: { id: 's1', businessName: 'Audit Vendor A Industries' },
        approvedAt: server.approvedAt,
        aiReview: server.aiReview,
      },
    });
  }
  if (path === '/admin/products/p1/review' && method === 'POST') {
    const { decision } = body as { decision: string };
    if (decision === 'APPROVED') {
      server.status = 'PUBLISHED';
      server.approvedAt = server.approvesAt;
    } else {
      server.status = decision === 'REJECTED' ? 'REJECTED' : 'DRAFT';
      server.approvedAt = null;
    }
    return json(200, { success: true, message: 'Reviewed', data: { product: product(server.status) } });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const signIn = (permissions: string[]) => {
  mockAuth.user = { id: 'u1', firstName: 'Ava', roles: ['ADMIN'], permissions };
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], status: 'PENDING_REVIEW', approvedAt: null, approvesAt: APPROVED_AT, aiReview: null };
  mockBack.mockClear();
  signIn(['admin:panel:access', 'product:approve', 'product:read:any']);
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  client.clear();
  setAccessToken(null);
});

const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <AdminProductReviewScreen />
    </QueryClientProvider>,
  );
const loaded = async () => {
  await mount();
  await screen.findByTestId('admin-product-name');
};

describe('when a listing was approved', () => {
  it('approved now, with the server’s time: "Status: Approved" and "Approved at", the website’s format — and nothing about how', async () => {
    server.status = 'PUBLISHED';
    server.approvedAt = APPROVED_AT;
    await loaded();
    expect(screen.getByTestId('admin-product-approved-status')).toHaveTextContent('Approved');
    expect(screen.getByTestId('admin-product-approved-at')).toHaveTextContent(shown(APPROVED_AT));
    expect(screen.getByText('Approved at')).toBeTruthy();
    // The two fields say only that it is approved, and when — never who or how (the website checks the same fields).
    const fields = [screen.getByTestId('admin-product-approved-status'), screen.getByTestId('admin-product-approved-at')];
    for (const how of [/approved by/i, /manual/i, /\bAI\b/, /auto/i]) {
      for (const field of fields) expect(field).not.toHaveTextContent(how);
    }
    expect(screen.queryByText(/approved by/i)).toBeNull();
    // Not awaiting review: no decision to make.
    expect(screen.getByTestId('admin-product-decided')).toBeTruthy();
    expect(screen.queryByTestId('admin-product-approve')).toBeNull();
    // The only request was the admin endpoint's: the time is the server's, not made up here.
    expect(server.sent.map((request) => `${request.method} ${request.path}`)).toEqual(['GET /admin/products/p1']);
  });

  it('approved (APPROVED, not yet published) shows it too', async () => {
    server.status = 'APPROVED';
    server.approvedAt = APPROVED_AT;
    await loaded();
    expect(screen.getByTestId('admin-product-approved-at')).toHaveTextContent(shown(APPROVED_AT));
  });

  it('published but no time from the server: no crash, and no time shown — never "Invalid Date"', async () => {
    server.status = 'PUBLISHED';
    server.approvedAt = null;
    await loaded();
    expect(screen.queryByTestId('admin-product-approved-at')).toBeNull();
    expect(screen.queryByTestId('admin-product-approved-status')).toBeNull();
    expect(screen.queryByText(/invalid date/i)).toBeNull();
  });

  it('a value that is not a time is not shown', async () => {
    server.status = 'PUBLISHED';
    server.approvedAt = 'not-a-time';
    await loaded();
    expect(screen.queryByTestId('admin-product-approved-at')).toBeNull();
    expect(screen.queryByText(/invalid date/i)).toBeNull();
  });

  for (const status of ['PENDING_REVIEW', 'REJECTED', 'DRAFT', 'ARCHIVED']) {
    it(`${status}: no approval time, even if one were sent`, async () => {
      server.status = status;
      server.approvedAt = APPROVED_AT;
      await loaded();
      expect(screen.queryByTestId('admin-product-approved-at')).toBeNull();
      expect(screen.queryByTestId('admin-product-approved-status')).toBeNull();
      expect(screen.queryByText(shown(APPROVED_AT))).toBeNull();
    });
  }
});

describe('the decision, as on the website', () => {
  it('awaiting review: Approve, Request changes and Reject are there, and no approval time', async () => {
    await loaded();
    expect(screen.getByTestId('admin-product-approve')).toBeTruthy();
    expect(screen.getByTestId('admin-product-request-changes')).toBeTruthy();
    expect(screen.getByTestId('admin-product-reject')).toBeTruthy();
    expect(screen.queryByTestId('admin-product-approved-at')).toBeNull();
  });

  it('approving stays on the listing, which then shows it approved and when — the server’s time', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('admin-product-approve'));
    await fireEvent.press(screen.getByTestId('admin-product-confirm-confirm'));
    await waitFor(() => expect(screen.getByTestId('admin-product-approved-at')).toHaveTextContent(shown(APPROVED_AT)));
    expect(screen.getByTestId('admin-product-approved-status')).toHaveTextContent('Approved');
    expect(mockBack).not.toHaveBeenCalled();
    expect(server.sent.filter((request) => request.method === 'POST')).toEqual([
      { method: 'POST', path: '/admin/products/p1/review', body: { decision: 'APPROVED' } },
    ]);
    expect(screen.getByTestId('admin-product-decided')).toBeTruthy();
  });

  for (const [button, decision] of [
    ['admin-product-reject', 'REJECTED'],
    ['admin-product-request-changes', 'CHANGES_REQUIRED'],
  ] as const) {
    it(`${decision}: sent with the note, then back to the queue — no approval time`, async () => {
      await loaded();
      await fireEvent.changeText(screen.getByTestId('admin-product-note'), 'Please fix the photos');
      await fireEvent.press(screen.getByTestId(button));
      await fireEvent.press(screen.getByTestId('admin-product-confirm-confirm'));
      await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
      expect(server.sent.filter((request) => request.method === 'POST')).toEqual([
        { method: 'POST', path: '/admin/products/p1/review', body: { decision, reviewNote: 'Please fix the photos' } },
      ]);
      expect(screen.queryByTestId('admin-product-approved-at')).toBeNull();
    });
  }
});

describe('administrators only', () => {
  it('without product:approve the screen asks the server for nothing, and shows nothing of the listing', async () => {
    signIn(['admin:panel:access']);
    await mount();
    await screen.findByTestId('admin-forbidden');
    expect(server.sent).toEqual([]);
    expect(screen.queryByTestId('admin-product-approved-at')).toBeNull();
  });
});

/* ========================================================================== *
 * The AI review — the website's AiReviewCard, from the same admin response
 * ========================================================================== */

const aiReview = (overrides: Record<string, unknown> = {}) => ({
  id: 'r1',
  status: 'COMPLETED',
  recommendation: 'APPROVE',
  confidence: 0.96,
  reasons: [{ code: 'CLEAR', message: 'The listing is complete and consistent.', field: null }],
  flags: [],
  textFlags: [],
  imageReview: {
    status: 'CHECKED',
    notCheckedCode: null,
    eligible: 2,
    sent: 2,
    checked: 2,
    failed: 0,
    images: [
      { position: 0, outcome: 'CHECKED', wrongItem: false, textMismatch: false, lowQuality: false, contactDetails: false, confidence: 0.92, note: 'Background removed; drill cut out on white.' },
      { position: 1, outcome: 'CHECKED', wrongItem: true, textMismatch: true, lowQuality: false, contactDetails: false, confidence: 0.81, note: null },
    ],
    confidence: 0.95,
    flags: [],
  },
  trigger: 'SUBMISSION',
  autoApproval: null,
  model: 'gemini-3.6-flash',
  ...overrides,
});

describe('the AI review', () => {
  it('a completed review: status, recommendation, confidence, images, image confidence and model — the server values', async () => {
    server.aiReview = aiReview();
    await loaded();
    expect(screen.getByTestId('admin-product-ai')).toBeTruthy();
    expect(screen.getByTestId('admin-product-ai-status')).toHaveTextContent('COMPLETED');
    expect(screen.getByTestId('admin-product-ai-recommendation')).toHaveTextContent('APPROVE');
    expect(screen.getByTestId('admin-product-ai-confidence')).toHaveTextContent('96%');
    expect(screen.getByTestId('admin-product-ai-images')).toHaveTextContent('2 of 2 checked (CHECKED)');
    expect(screen.getByTestId('admin-product-ai-image-confidence')).toHaveTextContent('95%');
    expect(screen.getByTestId('admin-product-ai-model')).toHaveTextContent('gemini-3.6-flash');
    expect(screen.getByText('• The listing is complete and consistent.')).toBeTruthy();
    expect(screen.queryByTestId('admin-product-ai-open')).toBeNull();
  });

  it('each image by its position: outcome, confidence, findings and note — as the website words them', async () => {
    server.aiReview = aiReview();
    await loaded();
    expect(screen.getByTestId('admin-product-ai-image-0')).toHaveTextContent('Image 1: CHECKED · 92% · Background removed; drill cut out on white.');
    expect(screen.getByTestId('admin-product-ai-image-1')).toHaveTextContent('Image 2: CHECKED · 81% · wrongItem, textMismatch');
  });

  it('flags are listed as the server sent them', async () => {
    server.aiReview = aiReview({ recommendation: 'REVIEW', flags: ['IMAGE_WRONG_ITEM', 'IMAGE_MISMATCH'] });
    await loaded();
    expect(screen.getByTestId('admin-product-ai-flags')).toHaveTextContent('Flags: IMAGE_WRONG_ITEM, IMAGE_MISMATCH');
    expect(screen.getByTestId('admin-product-ai-recommendation')).toHaveTextContent('REVIEW');
  });

  it('approved by the server: "Approved automatically", in the website words', async () => {
    server.status = 'PUBLISHED';
    server.approvedAt = APPROVED_AT;
    server.aiReview = aiReview({ autoApproval: { outcome: 'APPROVED', blockers: [], evaluatedAt: APPROVED_AT } });
    await loaded();
    expect(screen.getByTestId('admin-product-ai-auto-approved')).toHaveTextContent(
      'The server approved and published this listing because its AI review passed every auto-approval check.',
      { exact: false },
    );
    expect(screen.queryByTestId('admin-product-ai-blocked')).toBeNull();
  });

  it('blocked: why, each check named as on the website — flags as "Flag: …", repeats once, an unknown code as itself', async () => {
    server.aiReview = aiReview({
      autoApproval: {
        outcome: 'BLOCKED',
        blockers: ['NOT_RECOMMENDED', 'IMAGE_FINDING', 'FLAGS_PRESENT', 'FLAG:IMAGE_WRONG_ITEM', 'IMAGES_NOT_CHECKED', 'IMAGE_COUNT_MISMATCH', 'SOMETHING_NEW'],
        evaluatedAt: APPROVED_AT,
      },
    });
    await loaded();
    const blocked = screen.getByTestId('admin-product-ai-blocked');
    for (const line of [
      '• The AI did not recommend approval',
      '• An image has a finding',
      '• The review raised flags',
      '• Flag: IMAGE_WRONG_ITEM',
      '• Not every image was checked',
      '• SOMETHING_NEW',
    ]) {
      expect(blocked).toHaveTextContent(line, { exact: false });
    }
    // IMAGES_NOT_CHECKED and IMAGE_COUNT_MISMATCH say the same thing: it is said once.
    expect(screen.getAllByText('• Not every image was checked')).toHaveLength(1);
  });

  it('blocked with no reasons given: no empty box', async () => {
    server.aiReview = aiReview({ autoApproval: { outcome: 'BLOCKED', blockers: [], evaluatedAt: APPROVED_AT } });
    await loaded();
    expect(screen.queryByTestId('admin-product-ai-blocked')).toBeNull();
  });

  it('no review yet: says one is queued automatically — nothing to start from here', async () => {
    server.aiReview = null;
    await loaded();
    expect(screen.getByTestId('admin-product-ai-none')).toHaveTextContent(
      'No AI review yet. One is queued automatically while AI review is on.',
    );
    expect(screen.queryByText(/run .*again/i)).toBeNull();
  });

  it('queued or running: says so, and the listing is read again every 3 seconds until it settles', async () => {
    jest.useFakeTimers();
    try {
      server.aiReview = aiReview({ status: 'QUEUED', recommendation: null, confidence: null, reasons: [], imageReview: null });
      await loaded();
      expect(screen.getByTestId('admin-product-ai-open')).toHaveTextContent('AI review queued…');
      const reads = () => server.sent.filter((request) => request.method === 'GET').length;
      const before = reads();
      server.aiReview = aiReview({ status: 'PROCESSING', recommendation: null, confidence: null, reasons: [], imageReview: null });
      await act(() => jest.advanceTimersByTime(3_100));
      await waitFor(() => expect(screen.getByTestId('admin-product-ai-open')).toHaveTextContent('AI review running…'));
      expect(reads()).toBeGreaterThan(before);
      expect(screen.getByTestId('admin-product-ai-images')).toHaveTextContent('—');

      // Settled: the card shows the result, and the reading stops.
      server.aiReview = aiReview();
      await act(() => jest.advanceTimersByTime(3_100));
      await waitFor(() => expect(screen.getByTestId('admin-product-ai-status')).toHaveTextContent('COMPLETED'));
      const settled = reads();
      await act(() => jest.advanceTimersByTime(10_000));
      expect(reads()).toBe(settled);
      expect(screen.queryByTestId('admin-product-ai-open')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a failed review: its status and no made-up numbers', async () => {
    server.aiReview = aiReview({ status: 'FAILED', recommendation: null, confidence: null, reasons: [], imageReview: null, lastErrorCode: 'PROVIDER_UNAVAILABLE' });
    await loaded();
    expect(screen.getByTestId('admin-product-ai-status')).toHaveTextContent('FAILED');
    expect(screen.getByTestId('admin-product-ai-recommendation')).toHaveTextContent('—');
    expect(screen.getByTestId('admin-product-ai-confidence')).toHaveTextContent('—');
    expect(screen.getByTestId('admin-product-ai-image-confidence')).toHaveTextContent('—');
    expect(screen.queryByTestId('admin-product-ai-open')).toBeNull();
  });

  it('the AI review comes only from the admin endpoint the screen already reads — nothing else is asked', async () => {
    server.aiReview = aiReview();
    await loaded();
    expect(new Set(server.sent.map((request) => `${request.method} ${request.path}`))).toEqual(new Set(['GET /admin/products/p1']));
  });

  it('without product:approve, nothing of the AI review is asked for or shown', async () => {
    signIn(['admin:panel:access']);
    server.aiReview = aiReview();
    await mount();
    await screen.findByTestId('admin-forbidden');
    expect(server.sent).toEqual([]);
    expect(screen.queryByTestId('admin-product-ai')).toBeNull();
  });
});
