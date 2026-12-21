import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  ONE ACCOUNT TYPE, ON SCREEN
 * ==========================================================================
 *
 * Profile shows ONE account type — never "Customer" beside "Vendor" — and the
 * Users console shows each account's type, flags an older account holding both
 * Vendor and Affiliate as "Needs review", lists only those on request, and
 * settles one through Resolve: a choice, a reason of 5–500 characters, and the
 * server's refusal in its own words. The role editor will not tick Vendor and
 * Affiliate together.
 *
 * The screens, hooks, API client and query cache are the app's own; the server
 * is a stand-in answering the way the real one is specified to.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/admin/users',
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { ProfileIdentity } from '../src/components/profile';
import type { SessionUser } from '../src/auth/session';
import AdminUsersScreen from '../app/admin/users';
/* eslint-enable import/first */

jest.setTimeout(30_000);

/* ========================================================================== *
 * Profile
 * ========================================================================== */

const person = (roles: string[], extra: Partial<SessionUser> = {}): SessionUser => ({
  id: 'u1',
  firstName: 'Asha',
  lastName: 'Rao',
  email: 'asha@example.com',
  roles,
  status: 'ACTIVE',
  emailVerified: true,
  ...extra,
});

describe('Profile shows one account type', () => {
  it.each([
    [['CUSTOMER'], 'Customer'],
    [['CUSTOMER', 'B2B_BUYER'], 'Business buyer'],
    [['CUSTOMER', 'VENDOR'], 'Vendor'],
    [['CUSTOMER', 'AFFILIATE'], 'Affiliate'],
    // An older account holding both: "Vendor", and no alarming notice.
    [['CUSTOMER', 'AFFILIATE', 'VENDOR'], 'Vendor'],
    [['CUSTOMER', 'B2B_BUYER', 'ADMIN'], 'Admin'],
  ])('%j shows "%s" and nothing else', async (roles, label) => {
    await render(<ProfileIdentity user={person(roles)} onAccount={jest.fn()} />);

    expect(screen.getByTestId('profile-account-type')).toHaveTextContent(label);
    expect(screen.queryAllByTestId(/^profile-role-/)).toHaveLength(0);
    for (const other of ['Customer', 'Business buyer', 'Vendor', 'Affiliate', 'Admin', 'Administrator']) {
      if (other !== label) expect(screen.queryByText(other)).toBeNull();
    }
    expect(screen.queryByText(/needs review/i)).toBeNull();
  });

  it("uses the server's account type when it sends one", async () => {
    await render(<ProfileIdentity user={person(['CUSTOMER', 'VENDOR'], { accountType: 'VENDOR', roleConflict: false })} onAccount={jest.fn()} />);
    expect(screen.getByTestId('profile-account-type')).toHaveTextContent('Vendor');
  });
});

/* ========================================================================== *
 * Users console
 * ========================================================================== */

type Row = {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  phone: null;
  roles: string[];
  accountType?: string;
  roleConflict?: boolean;
  status: string;
  emailVerified: boolean;
  lastLoginAt: null;
  createdAt: string;
};

const user = (id: string, name: string, roles: string[], extra: Partial<Row> = {}): Row => ({
  id,
  firstName: name,
  lastName: 'Test',
  fullName: `${name} Test`,
  email: `${name.toLowerCase()}@example.com`,
  phone: null,
  roles,
  status: 'ACTIVE',
  emailVerified: true,
  lastLoginAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...extra,
});

let server: {
  users: Row[];
  requests: { method: string; path: string; query: Record<string, string>; body: unknown }[];
  /** Answer the next account-type write with this, when set. */
  refuse: { status: number; message: string; errors?: { field: string; message: string }[] } | null;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path, search = ''] = full.split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.requests.push({ method, path, query, body });

  if (method === 'GET' && path === '/admin/users') {
    const items = query.roleConflict === 'true' ? server.users.filter((row) => row.roleConflict) : server.users;
    return json(200, {
      success: true,
      message: 'ok',
      data: items,
      meta: { pagination: { page: 1, limit: 20, total: items.length, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
    });
  }

  const resolve = path.match(/^\/admin\/users\/([^/]+)\/account-type$/);
  if (method === 'POST' && resolve) {
    if (server.refuse) {
      const refusal = server.refuse;
      server.refuse = null;
      return json(refusal.status, { success: false, message: refusal.message, errors: refusal.errors ?? [] });
    }
    const target = server.users.find((row) => row.id === resolve[1])!;
    const drop = (body as { keep: string }).keep === 'VENDOR' ? 'AFFILIATE' : 'VENDOR';
    target.roles = target.roles.filter((role) => role !== drop);
    target.accountType = (body as { keep: string }).keep;
    target.roleConflict = false;
    return json(200, { success: true, message: 'Account type resolved', data: { user: target } });
  }

  const roles = path.match(/^\/admin\/users\/([^/]+)\/roles$/);
  if (method === 'PATCH' && roles) {
    const wanted = (body as { roles: string[] }).roles;
    const conflicting = server.users.find((row) => row.id === roles[1])?.roleConflict;
    // The real server refuses a set that keeps both; this stand-in also refuses
    // any change to an account still flagged, to show the editor's error.
    if ((wanted.includes('VENDOR') && wanted.includes('AFFILIATE')) || conflicting) {
      return json(422, {
        success: false,
        message: 'Validation failed',
        errors: [{ field: 'body.roles', message: 'An account cannot be both a Vendor and an Affiliate.' }],
      });
    }
    const target = server.users.find((row) => row.id === roles[1])!;
    target.roles = wanted;
    return json(200, { success: true, message: 'ok', data: { user: target } });
  }

  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const ADMIN = ['admin:panel:access', 'user:read:any', 'user:manage', 'role:manage'];

let client: QueryClient;
beforeEach(() => {
  server = {
    users: [
      user('c1', 'Chitra', ['CUSTOMER'], { accountType: 'CUSTOMER', roleConflict: false }),
      user('v1', 'Vel', ['CUSTOMER', 'VENDOR'], { accountType: 'VENDOR', roleConflict: false }),
      // An older server: no accountType or roleConflict — worked out from the roles.
      user('a1', 'Anita', ['CUSTOMER', 'AFFILIATE']),
      user('x1', 'Xavier', ['CUSTOMER', 'AFFILIATE', 'VENDOR'], { accountType: 'VENDOR', roleConflict: true }),
    ],
    requests: [],
    refuse: null,
  };
  mockAuth.user = { id: 'admin-1', firstName: 'Ava', roles: ['ADMIN'], permissions: ADMIN };
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  client.clear();
  setAccessToken(null);
});

const loaded = async () => {
  await render(
    <QueryClientProvider client={client}>
      <AdminUsersScreen />
    </QueryClientProvider>,
  );
  await screen.findByTestId('admin-user-x1');
};
const lists = () => server.requests.filter((request) => request.method === 'GET' && request.path === '/admin/users');
const writes = () => server.requests.filter((request) => request.method !== 'GET');

describe('the Users console', () => {
  it("shows each account's one type, and flags Vendor + Affiliate for review", async () => {
    await loaded();

    expect(screen.getByTestId('admin-user-c1-account-type')).toHaveTextContent('Customer');
    expect(screen.getByTestId('admin-user-v1-account-type')).toHaveTextContent('Vendor');
    expect(screen.getByTestId('admin-user-a1-account-type')).toHaveTextContent('Affiliate');
    expect(screen.getByTestId('admin-user-x1-account-type')).toHaveTextContent('Vendor');

    expect(screen.getByTestId('admin-user-x1-role-conflict')).toHaveTextContent('Needs review: Vendor + Affiliate');
    for (const id of ['c1', 'v1', 'a1']) {
      expect(screen.queryByTestId(`admin-user-${id}-role-conflict`)).toBeNull();
      expect(screen.queryByTestId(`admin-user-${id}-resolve`)).toBeNull();
    }
    expect(screen.getByTestId('admin-user-x1-resolve')).toBeTruthy();
  });

  it('"Needs review" asks the server for conflicting accounts only', async () => {
    await loaded();
    expect(lists().at(-1)?.query.roleConflict).toBeUndefined();

    await fireEvent.press(screen.getByTestId('admin-users-needs-review'));
    await waitFor(() => expect(lists().at(-1)?.query.roleConflict).toBe('true'));
    await waitFor(() => expect(screen.queryByTestId('admin-user-c1')).toBeNull());
    expect(screen.getByTestId('admin-user-x1')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('admin-users-needs-review'));
    await waitFor(() => expect(screen.getByTestId('admin-user-c1')).toBeTruthy());
  });

  it('Resolve needs a choice and a reason of at least 5 characters, shows a refusal in the server words, then settles it', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('admin-user-x1-resolve'));

    expect(screen.getByText(/Earnings and records are kept — nothing is deleted\./)).toBeTruthy();
    const confirm = () => screen.getByTestId('admin-user-resolve-confirm');
    expect(confirm()).toBeDisabled();

    await fireEvent.press(screen.getByTestId('admin-user-resolve-keep-AFFILIATE'));
    expect(confirm()).toBeDisabled();

    await fireEvent.changeText(screen.getByTestId('admin-user-resolve-reason'), 'abc');
    expect(screen.getByText('Give a reason of at least 5 characters.')).toBeTruthy();
    expect(confirm()).toBeDisabled();

    await fireEvent.changeText(screen.getByTestId('admin-user-resolve-reason'), 'Asked to stay an affiliate only.');
    expect(confirm()).toBeEnabled();

    // Keeping Affiliate while the seller still has open orders: the server says no.
    server.refuse = { status: 409, message: 'This seller still has 2 open orders. Finish or cancel them before keeping Affiliate.' };
    await fireEvent.press(confirm());
    expect(await screen.findByTestId('admin-user-resolve-error')).toHaveTextContent(
      'This seller still has 2 open orders. Finish or cancel them before keeping Affiliate.',
    );
    expect(writes().at(-1)).toMatchObject({
      method: 'POST',
      path: '/admin/users/x1/account-type',
      body: { keep: 'AFFILIATE', reason: 'Asked to stay an affiliate only.' },
    });

    // Keep Vendor instead: it goes through, the sheet closes and the list is read again.
    const before = lists().length;
    await fireEvent.press(screen.getByTestId('admin-user-resolve-keep-VENDOR'));
    await fireEvent.press(confirm());
    await waitFor(() => expect(screen.queryByTestId('admin-user-resolve')).toBeNull());
    expect(writes().at(-1)?.body).toEqual({ keep: 'VENDOR', reason: 'Asked to stay an affiliate only.' });
    expect(screen.getByTestId('admin-users-resolved')).toHaveTextContent('Resolved: Xavier Test is kept as Vendor.');
    await waitFor(() => expect(lists().length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByTestId('admin-user-x1-role-conflict')).toBeNull());
    expect(screen.getByTestId('admin-user-x1-account-type')).toHaveTextContent('Vendor');
  });

  it("the role editor will not tick Vendor and Affiliate together", async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('admin-user-v1-roles'));

    const affiliate = screen.getByTestId('admin-user-role-AFFILIATE');
    expect(affiliate).toBeDisabled();
    expect(screen.getByText("Vendor and Affiliate can't be on the same account")).toBeTruthy();

    // Untick Vendor and Affiliate becomes available, and Vendor is the one held back.
    await fireEvent.press(screen.getByTestId('admin-user-role-VENDOR'));
    expect(screen.getByTestId('admin-user-role-AFFILIATE')).toBeEnabled();
    await fireEvent.press(screen.getByTestId('admin-user-role-AFFILIATE'));
    expect(screen.getByTestId('admin-user-role-VENDOR')).toBeDisabled();
  });

  it('an older account holding both can untick one, but cannot save both; the server 422 is shown in its words', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('admin-user-x1-roles'));

    expect(screen.getByTestId('admin-user-roles-exclusive')).toBeTruthy();
    expect(screen.getByTestId('admin-user-roles-save')).toBeDisabled();
    expect(screen.getByTestId('admin-user-role-VENDOR')).toBeEnabled();
    expect(screen.getByTestId('admin-user-role-AFFILIATE')).toBeEnabled();

    await fireEvent.press(screen.getByTestId('admin-user-role-AFFILIATE'));
    expect(screen.queryByTestId('admin-user-roles-exclusive')).toBeNull();
    expect(screen.getByTestId('admin-user-roles-save')).toBeEnabled();

    // The server refuses, naming the roles field: that message, not "Validation failed".
    await fireEvent.press(screen.getByTestId('admin-user-roles-save'));
    expect(await screen.findByTestId('admin-user-roles-error')).toHaveTextContent(
      'An account cannot be both a Vendor and an Affiliate.',
    );
  });
});
