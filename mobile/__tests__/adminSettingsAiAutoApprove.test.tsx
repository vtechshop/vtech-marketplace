import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  AI AUTO-APPROVAL IN PLATFORM SETTINGS — the website's card, on a phone
 * ==========================================================================
 *
 * The same setting, the same endpoint (`/admin/settings`), the same rules: the
 * administrators' switch, its state in words, "On since", and the deployment
 * switch (AI_AUTO_APPROVE_ALLOWED) the server reports. Changing it needs the
 * settings permission AND product:approve; the server checks both, the screen
 * only mirrors it. A refusal is shown in the server's own words.
 *
 * The screen, its hooks, the API client and the query cache are the app's own;
 * the server is a stand-in keeping the setting the way the real one does.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/admin/settings',
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import AdminSettingsScreen from '../app/admin/settings';
/* eslint-enable import/first */

type Sent = { method: string; path: string; body: unknown };

const SINCE = '2026-10-27T04:33:32.604Z';

let server: {
  sent: Sent[];
  aiAutoApprove: { enabled: boolean; enabledAt: string | null; allowedByDeployment: boolean };
  refuse: { status: number; message: string } | null;
  version: number;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const settings = () => ({
  platformName: 'Marketplace',
  supportEmail: 'help@example.com',
  maintenance: { enabled: false, message: null, enabledAt: null },
  limits: { sellerRegistrationOpen: true, affiliateRegistrationOpen: true, maxSponsoredSlots: 4 },
  settlement: null,
  cod: { enabled: true, maxOrderAmount: null },
  aiAutoApprove: { ...server.aiAutoApprove },
  updatedAt: `2026-10-27T00:00:0${server.version}.000Z`,
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path, body });

  if (path === '/admin/settings' && method === 'GET') {
    return json(200, { success: true, message: 'Settings fetched', data: { settings: settings() } });
  }
  if (path === '/admin/settings' && method === 'PATCH') {
    if (server.refuse) return json(server.refuse.status, { success: false, message: server.refuse.message });
    const wanted = (body as { aiAutoApprove?: { enabled: boolean } }).aiAutoApprove;
    if (wanted) {
      // The real server's rules: turning it on needs the deployment; enabledAt is the server's.
      if (wanted.enabled && !server.aiAutoApprove.allowedByDeployment) {
        return json(409, { success: false, message: 'AI auto-approval is not allowed in this deployment (AI_AUTO_APPROVE_ALLOWED is off)' });
      }
      server.aiAutoApprove = {
        ...server.aiAutoApprove,
        enabled: wanted.enabled,
        enabledAt: wanted.enabled ? (server.aiAutoApprove.enabled ? server.aiAutoApprove.enabledAt : SINCE) : null,
      };
    }
    server.version += 1;
    return json(200, { success: true, message: 'Settings updated', data: { settings: settings() } });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const signIn = (permissions: string[]) => {
  mockAuth.user = { id: 'u1', firstName: 'Ava', roles: ['ADMIN'], permissions };
};
const ALL = ['admin:panel:access', 'platform:settings:read', 'platform:settings:manage', 'product:approve'];

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], aiAutoApprove: { enabled: false, enabledAt: null, allowedByDeployment: true }, refuse: null, version: 1 };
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
      <AdminSettingsScreen />
    </QueryClientProvider>,
  );
const loaded = async () => {
  await mount();
  await screen.findByTestId('admin-settings-ai-auto-approve');
};
const status = () => screen.getByTestId('admin-settings-ai-auto-approve-status');
const toggle = () => screen.getByTestId('admin-settings-ai-auto-approve-toggle');
const writes = () => server.sent.filter((request) => request.method !== 'GET');
const isChecked = () => Boolean(toggle().props.accessibilityState?.checked);
const isDisabled = () => Boolean(toggle().props.accessibilityState?.disabled);

describe('AI auto-approval in Platform settings', () => {
  it('loads from the settings the website reads: OFF · Disabled, and the switch can be used', async () => {
    await loaded();
    expect(status()).toHaveTextContent('OFF · Disabled');
    expect(isChecked()).toBe(false);
    expect(isDisabled()).toBe(false);
    expect(screen.queryByTestId('admin-settings-ai-auto-approve-since')).toBeNull();
    expect(server.sent.map((request) => `${request.method} ${request.path}`)).toEqual(['GET /admin/settings']);
  });

  it('turning it ON sends only the switch, and shows ON · Enabled with the server’s "On since"', async () => {
    await loaded();
    await fireEvent.press(toggle());
    await waitFor(() => expect(status()).toHaveTextContent('ON · Enabled'));
    expect(writes()).toEqual([{ method: 'PATCH', path: '/admin/settings', body: { aiAutoApprove: { enabled: true } } }]);
    expect(isChecked()).toBe(true);
    expect(screen.getByTestId('admin-settings-ai-auto-approve-since')).toHaveTextContent(/^On since .+\. Reviews completed before then are not approved automatically\.$/);
  });

  it('already ON: shown as ON; turning it OFF clears it', async () => {
    server.aiAutoApprove = { enabled: true, enabledAt: SINCE, allowedByDeployment: true };
    await loaded();
    expect(status()).toHaveTextContent('ON · Enabled');
    expect(isChecked()).toBe(true);
    await fireEvent.press(toggle());
    await waitFor(() => expect(status()).toHaveTextContent('OFF · Disabled'));
    expect(writes()).toEqual([{ method: 'PATCH', path: '/admin/settings', body: { aiAutoApprove: { enabled: false } } }]);
    expect(screen.queryByTestId('admin-settings-ai-auto-approve-since')).toBeNull();
  });

  it('a refusal is shown in the server’s own words, and the switch stays as it was', async () => {
    server.refuse = { status: 403, message: 'You do not have permission to change AI auto-approval.' };
    await loaded();
    await fireEvent.press(toggle());
    const error = await screen.findByTestId('admin-settings-ai-auto-approve-error');
    expect(error).toHaveTextContent('You do not have permission to change AI auto-approval.');
    expect(status()).toHaveTextContent('OFF · Disabled');
  });

  it('deployment switch off, setting off: "Not available in this deployment", and the switch cannot be turned on', async () => {
    server.aiAutoApprove = { enabled: false, enabledAt: null, allowedByDeployment: false };
    await loaded();
    expect(status()).toHaveTextContent('OFF · Disabled');
    expect(screen.getByTestId('admin-settings-ai-auto-approve-unavailable')).toHaveTextContent(
      'cannot be turned on here',
      { exact: false },
    );
    expect(isDisabled()).toBe(true);
    expect(screen.queryByTestId('admin-settings-ai-auto-approve-not-operating')).toBeNull();
  });

  it('deployment switch off, setting on: "ON · Not operating", the warning, and it can still be turned off', async () => {
    server.aiAutoApprove = { enabled: true, enabledAt: SINCE, allowedByDeployment: false };
    await loaded();
    expect(status()).toHaveTextContent('ON · Not operating');
    expect(screen.getByTestId('admin-settings-ai-auto-approve-not-operating')).toHaveTextContent(
      'no product is approved automatically even though this setting is on',
      { exact: false },
    );
    expect(isDisabled()).toBe(false);
    await fireEvent.press(toggle());
    await waitFor(() => expect(status()).toHaveTextContent('OFF · Disabled'));
    expect(screen.getByTestId('admin-settings-ai-auto-approve-unavailable')).toBeTruthy();
  });

  it('without product:approve: it can be seen but not changed, and the screen says why', async () => {
    signIn(['admin:panel:access', 'platform:settings:read', 'platform:settings:manage']);
    await loaded();
    expect(isDisabled()).toBe(true);
    expect(screen.getByTestId('admin-settings-ai-auto-approve-needs-approve')).toHaveTextContent(
      'Changing this also needs permission to approve products.',
    );
    await fireEvent.press(toggle());
    expect(writes()).toEqual([]);
  });

  it('read-only settings access: shown, never changeable', async () => {
    signIn(['admin:panel:access', 'platform:settings:read', 'product:approve']);
    await loaded();
    expect(isDisabled()).toBe(true);
    expect(screen.getByTestId('admin-settings-read-only')).toBeTruthy();
    expect(screen.queryByTestId('admin-settings-ai-auto-approve-needs-approve')).toBeNull();
  });

  it('the rest of Platform settings is still there, unchanged', async () => {
    await loaded();
    for (const card of ['admin-settings-general', 'admin-settings-registration', 'admin-settings-cod', 'admin-settings-maintenance']) {
      expect(screen.getByTestId(card)).toBeTruthy();
    }
    // A registration switch still saves on its own, as before.
    await fireEvent.press(screen.getByTestId('admin-settings-seller-registration'));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ limits: { sellerRegistrationOpen: false } });
  });
});
