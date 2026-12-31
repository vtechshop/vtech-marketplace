import React from 'react';
import fs from 'fs';
import path from 'path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  FEATURE CONTROLS (SaaS S2) — the website's screen, on a phone
 * ==========================================================================
 *
 * The same endpoint (`/admin/features`), the same one-switch-per-PATCH call,
 * the same permissions: seen on platform:settings:read, changed on
 * platform:features:manage. Every change is confirmed first; the result shown
 * is the server's. A feature not built yet has no button. A refusal is shown in
 * the server's own words.
 *
 * Parity with the website is checked against the website's own files: the same
 * permission string, and the screen filed under the same group and gate.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/admin/features',
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import AdminFeaturesScreen from '../app/admin/features';
import { ADMIN_GROUPS, ADMIN_SECTIONS, PERMISSIONS } from '../src/features/admin/permissions';
/* eslint-enable import/first */

type Sent = { method: string; path: string; body: unknown };

const SWITCHES = [
  ['stores', 'Seller stores', false, false],
  ['storeDirectory', 'Store directory', false, false],
  ['storeBuilder', 'Store builder', false, false],
  ['subscriptionPurchase', 'Subscription purchase', false, false],
  ['subscriptions.enforced', 'Subscription enforcement', false, false],
  ['storeStaff', 'Store staff', false, false],
  ['multiSellerCheckout', 'Multi-seller checkout', false, true],
  ['sponsorAds', 'Sponsor Ads', true, true],
  ['askAi', 'Ask AI', true, true],
  ['vendorPlatformFee', 'Annual vendor platform fee', false, true],
] as const;

let server: {
  sent: Sent[];
  state: Record<string, boolean>;
  refuse: { status: number; message: string } | null;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const features = () =>
  SWITCHES.map(([key, label, defaultEnabled, available]) => ({
    key,
    label,
    description: `${label} description`,
    offMeans: `${label} off means`,
    enabled: server.state[key],
    defaultEnabled,
    available,
  }));

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const route = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path: decodeURIComponent(route), body });

  if (route === '/admin/features' && method === 'GET') {
    return json(200, { success: true, message: 'Feature switches fetched', data: { features: features() } });
  }
  const match = route.match(/^\/admin\/features\/(.+)$/);
  if (match && method === 'PATCH') {
    if (server.refuse) return json(server.refuse.status, { success: false, message: server.refuse.message });
    const key = decodeURIComponent(match[1]);
    const { enabled } = body as { enabled: boolean };
    const changed = server.state[key] !== enabled;
    server.state[key] = enabled;
    return json(200, { success: true, message: 'Feature switch updated', data: { changed, features: features() } });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

const signIn = (permissions: string[]) => {
  mockAuth.user = { id: 'u1', firstName: 'Ava', roles: ['ADMIN'], permissions };
};
const ALL = ['admin:panel:access', 'platform:settings:read', 'platform:features:manage'];

let client: QueryClient;
beforeEach(() => {
  server = {
    sent: [],
    state: Object.fromEntries(SWITCHES.map(([key, , defaultEnabled]) => [key, defaultEnabled])),
    refuse: null,
  };
  signIn(ALL);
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
      <AdminFeaturesScreen />
    </QueryClientProvider>,
  );
const loaded = async () => {
  await mount();
  await screen.findByTestId('admin-feature-sponsorAds');
};
const stateOf = (key: string) => screen.getByTestId(`admin-feature-state-${key}`);
// The app's Badge writes its label in title case ("On"); the words are what matter.
const ON = /^on$/i;
const OFF = /^off$/i;
const writes = () => server.sent.filter((request) => request.method !== 'GET');

describe('Feature controls', () => {
  it('shows every switch in its approved starting state', async () => {
    await loaded();

    for (const [key, label, defaultEnabled] of SWITCHES) {
      const card = screen.getByTestId(`admin-feature-${key}`);
      expect(within(card).getByText(label)).toBeTruthy();
      expect(stateOf(key)).toHaveTextContent(defaultEnabled ? ON : OFF);
    }
    expect(server.sent.map((request) => `${request.method} ${request.path}`)).toEqual(['GET /admin/features']);
  });

  it('offers no button for a feature that is not built yet', async () => {
    await loaded();

    for (const [key, , , available] of SWITCHES) {
      const button = screen.queryByTestId(`admin-feature-toggle-${key}`);
      if (available) expect(button).toBeTruthy();
      else expect(button).toBeNull();
    }
    expect(within(screen.getByTestId('admin-feature-stores')).getByText('Not available yet')).toBeTruthy();
  });

  it('asks first, then turns Sponsor Ads off with one PATCH, and shows the server’s answer', async () => {
    await loaded();

    await fireEvent.press(screen.getByTestId('admin-feature-toggle-sponsorAds'));
    expect(screen.getByTestId('admin-features-confirm')).toBeTruthy();
    expect(screen.getByText('Turn Sponsor Ads off?')).toBeTruthy();
    expect(writes()).toEqual([]);

    await fireEvent.press(screen.getByTestId('admin-features-confirm-confirm'));

    await waitFor(() => expect(screen.getByTestId('admin-features-saved')).toBeTruthy());
    expect(screen.getByTestId('admin-features-saved')).toHaveTextContent(/Sponsor Ads is now OFF, for everyone/);
    expect(writes()).toEqual([{ method: 'PATCH', path: '/admin/features/sponsorAds', body: { enabled: false } }]);
    await waitFor(() => expect(stateOf('sponsorAds')).toHaveTextContent(OFF));
  });

  it('cancelling sends nothing', async () => {
    await loaded();

    await fireEvent.press(screen.getByTestId('admin-feature-toggle-askAi'));
    await fireEvent.press(screen.getByTestId('admin-features-confirm-cancel'));

    expect(writes()).toEqual([]);
    expect(stateOf('askAi')).toHaveTextContent(ON);
  });

  it('shows a refusal in the server’s words and keeps the old state', async () => {
    server.refuse = { status: 403, message: 'You do not have permission to perform this action' };
    await loaded();

    await fireEvent.press(screen.getByTestId('admin-feature-toggle-askAi'));
    await fireEvent.press(screen.getByTestId('admin-features-confirm-confirm'));

    await waitFor(() => expect(screen.getByTestId('admin-features-change-error')).toBeTruthy());
    expect(screen.getByTestId('admin-features-change-error')).toHaveTextContent(
      /You do not have permission to perform this action/,
    );
    expect(stateOf('askAi')).toHaveTextContent(ON);
    expect(screen.queryByTestId('admin-features-saved')).toBeNull();
  });

  it('is read only without platform:features:manage', async () => {
    signIn(['admin:panel:access', 'platform:settings:read']);
    await loaded();

    expect(screen.getByText('Read only')).toBeTruthy();
    for (const [key] of SWITCHES) expect(screen.queryByTestId(`admin-feature-toggle-${key}`)).toBeNull();
  });
});

describe('parity with the website', () => {
  const repo = path.resolve(__dirname, '../..');
  const webRoles = fs.readFileSync(path.join(repo, 'client/src/constants/roles.js'), 'utf8');
  const webSections = fs.readFileSync(path.join(repo, 'client/src/components/layout/adminSections.js'), 'utf8');
  const serverPermissions = fs.readFileSync(path.join(repo, 'server/src/constants/permissions.js'), 'utf8');

  it('uses the same permission string as the website and the server', () => {
    expect(PERMISSIONS.PLATFORM_FEATURES_MANAGE).toBe('platform:features:manage');
    expect(webRoles).toContain("PLATFORM_FEATURES_MANAGE: 'platform:features:manage'");
    expect(serverPermissions).toContain("PLATFORM_FEATURES_MANAGE: 'platform:features:manage'");
  });

  it('files Feature controls under Platform, gated on platform:settings:read, as the website does', () => {
    const section = ADMIN_SECTIONS.find((entry) => entry.to === '/admin/features');
    expect(section).toMatchObject({
      label: 'Feature controls',
      group: 'platform',
      permission: PERMISSIONS.PLATFORM_SETTINGS_READ,
    });
    expect(ADMIN_GROUPS.find((group) => group.key === 'platform')?.label).toBe('Platform');

    expect(webSections).toMatch(/\{ key: 'platform', label: 'Platform' \}/);
    expect(webSections).toMatch(
      /to: '\/admin\/features',\s*label: 'Feature controls',\s*group: 'platform',\s*permission: PERMISSIONS\.PLATFORM_SETTINGS_READ/,
    );
  });

  it('lists the same ten switches the server defines, in the same order', () => {
    const server = fs.readFileSync(path.join(repo, 'server/src/constants/featureSwitches.js'), 'utf8');
    const keys = [...server.matchAll(/^\s+key: '([^']+)',$/gm)].map((match) => match[1]);
    expect(keys).toEqual(SWITCHES.map(([key]) => key));
  });
});
