import React from 'react';
import { AppState } from 'react-native';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  THE PROCUREMENT CONVERSATION IS READ AGAIN WHEN YOU COME BACK
 *  (B2B-203 buyer · SOPS-145 seller)
 * ==========================================================================
 *
 * The website's conversation is not polled. It is read again when the browser
 * tab regains focus (`useMessages`: `refetchOnWindowFocus: true`), and after a
 * message is sent. The app's was read when the screen opened and after the
 * person's own message — and never again, so the other side's reply stayed
 * invisible until the screen was closed and reopened.
 *
 * A phone has no tab. "Coming back" is the app returning to the foreground, or
 * the screen being returned to from another one. Both now read the thread
 * again — once, only if what is held is no longer fresh, and never on a timer.
 *
 * Real panels, real hooks, real API client, real query cache. The server is a
 * stand-in that keeps a thread; the operating system's "the app is active
 * again" and the navigator's "this screen has focus again" are delivered the
 * way those two deliver them. Time is the test's own, so "no longer fresh" is
 * a matter of moving the clock, not of waiting.
 */
type FocusEffect = () => void | (() => void);
const mockFocus: { effects: FocusEffect[] } = { effects: [] };

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    Stack: { Screen: () => null },
    // As the navigator does it: the effect runs when the screen gains focus.
    useFocusEffect: (effect: FocusEffect) => {
      ReactLib.useEffect(() => {
        mockFocus.effects.push(effect);
        effect();
        return () => {
          mockFocus.effects = mockFocus.effects.filter((entry) => entry !== effect);
        };
      }, [effect]);
    },
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

/* eslint-disable import/first */
import { ConversationPanel } from '../src/components/b2b/ConversationPanel';
import { RfqConversation } from '../src/components/vendor/RfqConversation';
import { useAppFocusForQueries } from '../src/lib/appFocus';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the two conversations */

interface PanelCase {
  name: string;
  Panel: React.ComponentType<{ conversationId: string }>;
  /** This side's route to the thread. */
  base: string;
  /** How long what it holds counts as fresh — the hook's own figure. */
  freshForMs: number;
  /** The message box and its button. */
  input: string;
  send: string;
}

const PANELS: PanelCase[] = [
  { name: 'B2B-203 buyer conversation', Panel: ConversationPanel, base: '/customer/b2b/conversations', freshForMs: 5_000, input: 'conversation-input', send: 'conversation-send' },
  { name: 'SOPS-145 seller conversation', Panel: RfqConversation, base: '/vendor/b2b/conversations', freshForMs: 30_000, input: 'rfq-message-input', send: 'rfq-message-send' },
];

/* ------------------------------------------------------------------ the stand-in server */

interface Message {
  id: string;
  senderType: string;
  mine: boolean;
  body: string;
  attachments: { id: string; filename: string }[];
  createdAt: string;
}

let server: { thread: Message[]; pageSize: number; fail: boolean; requests: string[]; tokens: (string | undefined)[] };
let current: PanelCase;

const said = (id: string, body: string, mine = false, attachments: Message['attachments'] = []): Message => ({
  id,
  senderType: mine ? 'BUYER' : 'SELLER',
  mine,
  body,
  attachments,
  createdAt: '2026-10-13T08:00:00.000Z',
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path, queryString = ''] = full.split('?');
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path}${queryString ? `?${queryString}` : ''}`);
  server.tokens.push(init?.headers?.Authorization);

  const messages = `${current.base}/c1/messages`;
  if (method === 'GET' && path === messages) {
    if (server.fail) return json(503, { success: false, message: 'The server is busy.', code: 'UNAVAILABLE' });
    const page = Number(/(?:^|&)page=(\d+)/.exec(queryString)?.[1] ?? 1);
    const start = (page - 1) * server.pageSize;
    const slice = server.thread.slice(start, start + server.pageSize);
    return json(200, {
      success: true,
      message: 'ok',
      data: slice,
      meta: { pagination: { page, total: server.thread.length, hasNextPage: start + server.pageSize < server.thread.length } },
    });
  }
  if (method === 'POST' && path === messages) {
    const body = (JSON.parse(init?.body ?? '{}') as { body: string }).body;
    server.thread.push(said(`m${server.thread.length + 1}`, body, true));
    return json(201, { success: true, message: 'ok', data: {} });
  }
  if (method === 'POST' && path === `${current.base}/c1/read`) {
    return json(200, { success: true, message: 'ok', data: {} });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const reads = () => server.requests.filter((request) => request.startsWith('GET ') && request.includes('/c1/messages')).length;
const posts = () => server.requests.filter((request) => request.startsWith('POST ') && request.endsWith('/c1/messages')).length;

/* ------------------------------------------------------------------ the phone */

type AppStateListener = (status: string) => void;
let appListeners: AppStateListener[] = [];
let subscriptions = 0;
let removals = 0;

/** The operating system: the app went to the background, and has come back. */
const comeBackToTheApp = async () => {
  await act(async () => {
    for (const listener of [...appListeners]) listener('background');
    for (const listener of [...appListeners]) listener('active');
  });
};
/** The navigator: another screen was on top, and this one has focus again. */
const comeBackToTheScreen = async () => {
  await act(async () => {
    for (const effect of [...mockFocus.effects]) effect();
  });
};
/** Time passes. */
const later = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

/** The app's root wiring, and the panel inside it. */
function App() {
  useAppFocusForQueries();
  const Panel = current.Panel;
  return <Panel conversationId="c1" />;
}
const tree = () => (
  <QueryClientProvider client={client}>
    <App />
  </QueryClientProvider>
);
const mount = async () => {
  view = await render(tree());
  await waitFor(() => expect(screen.getByText('Is it in stock?')).toBeTruthy());
};

beforeEach(() => {
  jest.useFakeTimers();
  mockFocus.effects = [];
  appListeners = [];
  subscriptions = 0;
  removals = 0;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: AppStateListener) => {
    subscriptions += 1;
    appListeners.push(listener);
    return {
      remove: () => {
        removals += 1;
        appListeners = appListeners.filter((entry) => entry !== listener);
      },
    };
  }) as never);
  focusManager.setFocused(true);

  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { thread: [said('m1', 'Is it in stock?', true)], pageSize: 100, fail: false, requests: [], tokens: [] };
  // The app's own defaults for freshness and for reading again on return.
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 30_000, refetchOnWindowFocus: false },
      mutations: { gcTime: Infinity },
    },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
  focusManager.setFocused(undefined);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/* ========================================================================== */

describe.each(PANELS)('$name', (panel) => {
  beforeEach(() => {
    current = panel;
  });

  it('1 / 11 / 12 — the thread loads once, as the signed-in account, from this side’s own route', async () => {
    await mount();

    expect(reads()).toBe(1);
    expect(server.requests.filter((request) => request.startsWith('GET '))).toEqual([
      expect.stringContaining(`GET ${panel.base}/c1/messages?`),
    ]);
    for (const token of server.tokens) expect(token).toBe('Bearer access-123');
  });

  it('2 / 3 — coming back to the app shows what the other side said meanwhile', async () => {
    await mount();

    // The other party replies while the app is away.
    server.thread.push(said('m2', 'Yes, 400 units ready.'));
    await later(panel.freshForMs + 1_000);
    expect(screen.queryByText('Yes, 400 units ready.')).toBeNull();

    await comeBackToTheApp();

    await waitFor(() => expect(screen.getByText('Yes, 400 units ready.')).toBeTruthy());
    expect(screen.getByText('Is it in stock?')).toBeTruthy();
    expect(reads()).toBe(2);
  });

  it('2 / 3 — so does coming back to the screen from another one', async () => {
    await mount();

    server.thread.push(said('m2', 'Yes, 400 units ready.'));
    await later(panel.freshForMs + 1_000);

    await comeBackToTheScreen();

    await waitFor(() => expect(screen.getByText('Yes, 400 units ready.')).toBeTruthy());
    expect(reads()).toBe(2);
  });

  it('4 — coming back while what is held is still fresh asks for nothing', async () => {
    await mount();

    await comeBackToTheApp();
    await comeBackToTheScreen();
    await later(50);

    expect(reads()).toBe(1);
  });

  it('4 — coming back to the app and to the screen at once is ONE read, not two', async () => {
    await mount();
    server.thread.push(said('m2', 'Yes, 400 units ready.'));
    await later(panel.freshForMs + 1_000);

    await act(async () => {
      for (const listener of [...appListeners]) listener('background');
      for (const listener of [...appListeners]) listener('active');
      for (const effect of [...mockFocus.effects]) effect();
      for (const listener of [...appListeners]) listener('active');
    });

    await waitFor(() => expect(screen.getByText('Yes, 400 units ready.')).toBeTruthy());
    expect(reads()).toBe(2);
  });

  it('nothing is asked for while nobody comes back — there is no timer', async () => {
    await mount();
    server.thread.push(said('m2', 'Yes, 400 units ready.'));

    await later(10 * 60_000);

    expect(reads()).toBe(1);
    expect(screen.queryByText('Yes, 400 units ready.')).toBeNull();
  });

  it('5 — being drawn again does not listen twice, or ask again', async () => {
    await mount();

    for (let again = 0; again < 5; again += 1) await view!.rerender(tree());

    expect(subscriptions).toBe(1);
    expect(appListeners).toHaveLength(1);
    expect(mockFocus.effects).toHaveLength(1);
    expect(reads()).toBe(1);
  });

  it('6 — closing the screen stops listening; coming back to the app then asks for nothing', async () => {
    await mount();

    await view!.unmount();
    view = null;

    expect(removals).toBe(1);
    expect(appListeners).toHaveLength(0);
    expect(mockFocus.effects).toHaveLength(0);

    server.thread.push(said('m2', 'Yes, 400 units ready.'));
    jest.advanceTimersByTime(panel.freshForMs + 1_000);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    jest.advanceTimersByTime(50);
    expect(reads()).toBe(1);
  });

  it('7 / 8 — sending still works: one request, and the message appears once', async () => {
    await mount();

    await fireEvent.changeText(screen.getByTestId(panel.input), 'Can you do 500?');
    await fireEvent.press(screen.getByTestId(panel.send));

    await waitFor(() => expect(screen.getByText('Can you do 500?')).toBeTruthy());
    expect(posts()).toBe(1);
    expect(screen.getAllByText('Can you do 500?')).toHaveLength(1);
    expect(server.thread.map((message) => message.body)).toEqual(['Is it in stock?', 'Can you do 500?']);
    // The box is empty again: a second tap cannot send it twice.
    expect(screen.getByTestId(panel.input).props.value).toBe('');
  });

  it('8 — coming back after sending does not show the message twice', async () => {
    await mount();
    await fireEvent.changeText(screen.getByTestId(panel.input), 'Can you do 500?');
    await fireEvent.press(screen.getByTestId(panel.send));
    await waitFor(() => expect(screen.getByText('Can you do 500?')).toBeTruthy());

    await later(panel.freshForMs + 1_000);
    await comeBackToTheApp();
    await later(50);

    expect(screen.getAllByText('Can you do 500?')).toHaveLength(1);
    expect(screen.getAllByText('Is it in stock?')).toHaveLength(1);
    expect(posts()).toBe(1);
  });

  it('9 — a long thread is still read page after page, and again in full on coming back', async () => {
    server.pageSize = 2;
    server.thread = [
      said('m1', 'Is it in stock?', true),
      said('m2', 'Yes.'),
      said('m3', 'What is the lead time?', true),
    ];
    await mount();

    // Both pages, without anybody asking: the newest message is on the last one.
    await waitFor(() => expect(screen.getByText('What is the lead time?')).toBeTruthy());
    expect(reads()).toBe(2);

    server.thread.push(said('m4', 'Seven days.'));
    await later(panel.freshForMs + 1_000);
    await comeBackToTheApp();

    await waitFor(() => expect(screen.getByText('Seven days.')).toBeTruthy());
    for (const body of ['Is it in stock?', 'Yes.', 'What is the lead time?', 'Seven days.']) {
      expect(screen.getAllByText(body)).toHaveLength(1);
    }
  });

  it('10 — a read that fails on coming back is said, and the messages already there stay', async () => {
    await mount();

    server.fail = true;
    await later(panel.freshForMs + 1_000);
    await comeBackToTheApp();

    await waitFor(() => expect(screen.getByText('The server is busy.')).toBeTruthy());
    expect(screen.getByText('Is it in stock?')).toBeTruthy();
    // And it is not tried again by itself.
    await later(60_000);
    expect(reads()).toBe(2);
  });

  it('13 — a message that carries an attachment still shows its name', async () => {
    server.thread = [
      said('m1', 'Is it in stock?', true),
      said('m2', 'The spec sheet.', false, [{ id: 'a1', filename: 'spec-sheet.pdf' }]),
    ];
    await mount();

    expect(screen.getByText('spec-sheet.pdf')).toBeTruthy();
  });

  it('only this thread’s own routes are ever called', async () => {
    await mount();
    server.thread.push(said('m2', 'Yes, 400 units ready.'));
    await later(panel.freshForMs + 1_000);
    await comeBackToTheApp();
    await waitFor(() => expect(reads()).toBe(2));

    for (const request of server.requests) {
      expect(request).toContain(`${panel.base}/c1/`);
    }
  });
});
