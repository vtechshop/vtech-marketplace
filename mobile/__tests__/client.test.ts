import * as SecureStore from 'expo-secure-store';
import { api, ApiError, setAccessToken, setSessionLostHandler } from '../src/api/client';
import { sessionStore } from '../src/auth/session';

/**
 * ==========================================================================
 *  API CLIENT  (Phase P5, P16, P19, P21)
 * ==========================================================================
 *
 * The behaviours here are the ones whose failure is expensive and invisible:
 * a refresh storm that signs everybody out, a retry loop, a token in a log.
 *
 * `fetch` is stubbed — it is the network boundary, not business logic. Nothing
 * about what the server DECIDES is faked: these specs assert what the client
 * does with a given status code, which is exactly its job.
 */

const store = (SecureStore as unknown as { __store: Map<string, string> }).__store;

const envelope = (data: unknown, extra: Record<string, unknown> = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ success: true, message: 'ok', data, ...extra }),
});

const failure = (status: number, body: Record<string, unknown> = {}) => ({
  ok: false,
  status,
  json: async () => ({ success: false, message: 'nope', ...body }),
});

/** Await a call that is expected to reject, and return the ApiError it threw. */
async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
    throw new Error('expected the request to reject, but it resolved');
  } catch (caught) {
    return caught as ApiError;
  }
}

beforeEach(() => {
  store.clear();
  setAccessToken(null);
  setSessionLostHandler(null);
  jest.clearAllMocks();
});

describe('requests', () => {
  it('sends the bearer token and the native-client header', async () => {
    setAccessToken('access-123');
    global.fetch = jest.fn().mockResolvedValue(envelope({ ok: true }));

    await api.get('/catalog/products');

    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer access-123');
    // What makes the server return the rotated refresh token in the body.
    expect(init.headers['X-Client']).toBe('mobile');
  });

  it('omits the bearer token on an anonymous request', async () => {
    setAccessToken('access-123');
    global.fetch = jest.fn().mockResolvedValue(envelope({}));

    await api.post('/auth/login', { email: 'a@b.test' }, { anonymous: true });

    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(init.headers.Authorization).toBeUndefined();
  });

  it('unwraps the server envelope down to `data`', async () => {
    global.fetch = jest.fn().mockResolvedValue(envelope({ product: { id: 'p1' } }));
    expect(await api.get('/catalog/products/p1')).toEqual({ product: { id: 'p1' } });
  });

  it('keeps `meta` when the caller asks for the envelope', async () => {
    // Sponsored placements and pagination both live in meta, and both matter.
    global.fetch = jest
      .fn()
      .mockResolvedValue(envelope([{ id: 'p1' }], { meta: { sponsored: [{ slot: 0 }] } }));

    const result = await api.envelope('/catalog/search');
    expect(result.data).toEqual([{ id: 'p1' }]);
    expect(result.meta?.sponsored).toEqual([{ slot: 0 }]);
  });
});

describe('errors are normalised into one shape', () => {
  it('turns a network failure into a retryable ApiError', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed'));

    const error = await rejection(api.get('/catalog/products'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error.isNetworkError).toBe(true);
    expect(error.isRetryable).toBe(true);
    expect(error.status).toBe(0);
  });

  it('carries field errors from a 422', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      failure(422, {
        code: 'VALIDATION_ERROR',
        errors: [{ field: 'body.email', message: 'Enter a valid email' }],
      }),
    );

    const error = await rejection(api.post('/auth/login', {}));

    expect(error.isValidation).toBe(true);
    expect(error.fieldErrors).toEqual([{ field: 'body.email', message: 'Enter a valid email' }]);
  });

  it('does not offer a retry on a 403', async () => {
    global.fetch = jest.fn().mockResolvedValue(failure(403));
    const error = await rejection(api.get('/admin/users'));

    expect(error.isForbidden).toBe(true);
    // Retrying a permission failure will never help, and offering the button
    // teaches people to press it.
    expect(error.isRetryable).toBe(false);
  });

  it('survives a response that is not JSON at all', async () => {
    // A proxy's HTML error page. "Unexpected token <" helps nobody.
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    });

    const error = await rejection(api.get('/catalog/products'));
    expect(error.status).toBe(502);
    expect(error.message).not.toContain('Unexpected token');
    expect(error.isRetryable).toBe(true);
  });
});

describe('refresh', () => {
  it('refreshes once on a 401 and replays the original request', async () => {
    await sessionStore.setRefreshToken('refresh-1');
    setAccessToken('expired');

    global.fetch = jest
      .fn()
      // 1. the original request
      .mockResolvedValueOnce(failure(401))
      // 2. the refresh
      .mockResolvedValueOnce(
        envelope({ accessToken: 'access-2', refreshToken: 'refresh-2', user: { id: 'u1' } }),
      )
      // 3. the replay
      .mockResolvedValueOnce(envelope({ orders: [] }));

    expect(await api.get('/customer/orders')).toEqual({ orders: [] });
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(3);

    // The rotated token replaced the old one, or the next launch would present
    // a consumed token and the server would treat it as theft.
    expect(await sessionStore.getRefreshToken()).toBe('refresh-2');
  });

  it('refreshes ONCE for many concurrent 401s', async () => {
    await sessionStore.setRefreshToken('refresh-1');
    setAccessToken('expired');

    let refreshCalls = 0;
    global.fetch = jest.fn().mockImplementation(async (url: string) => {
      if (String(url).includes('/auth/refresh')) {
        refreshCalls += 1;
        return envelope({ accessToken: 'access-2', refreshToken: 'refresh-2', user: {} });
      }
      // Every non-refresh call fails once, then succeeds.
      return refreshCalls === 0 ? failure(401) : envelope({ ok: true });
    });

    await Promise.all([
      api.get('/customer/orders'),
      api.get('/customer/cart'),
      api.get('/customer/addresses'),
    ]);

    /**
     * THE SPEC THAT MATTERS MOST IN THIS FILE.
     *
     * Without single-flight, three screens mounting at once produce three
     * refreshes; two of them present an already-rotated token, the server
     * treats that as a stolen token and revokes EVERY session — so the app
     * signs the user out on every cold start.
     */
    expect(refreshCalls).toBe(1);
  });

  it('never loops: a second 401 after a successful refresh gives up', async () => {
    await sessionStore.setRefreshToken('refresh-1');
    setAccessToken('expired');

    const lost = jest.fn();
    setSessionLostHandler(lost);

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(failure(401))
      .mockResolvedValueOnce(envelope({ accessToken: 'access-2', user: {} }))
      // Still 401 with a brand-new token: the account is gone, not stale.
      .mockResolvedValueOnce(failure(401));

    await expect(api.get('/customer/orders')).rejects.toBeInstanceOf(ApiError);

    // Three calls, not an unbounded loop.
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(3);
  });

  it('does not refresh or replay when the 401 is about a typed password', async () => {
    await sessionStore.setRefreshToken('refresh-1');
    setAccessToken('valid');

    const lost = jest.fn();
    setSessionLostHandler(lost);

    // Change-password with the wrong CURRENT password: the session is fine.
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(failure(401, { code: 'INVALID_CREDENTIALS', message: 'Current password is incorrect' }));

    const error = await rejection(
      api.patch('/auth/change-password', { currentPassword: 'wrong', newPassword: 'Another1x' }),
    );

    expect(error.code).toBe('INVALID_CREDENTIALS');
    // Sent ONCE: no refresh, no second attempt with the same wrong password.
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(1);
    expect(lost).not.toHaveBeenCalled();
    expect(await sessionStore.getRefreshToken()).toBe('refresh-1');
  });

  it('never loops on a LIST either: the envelope request has the same guard', async () => {
    await sessionStore.setRefreshToken('refresh-1');
    setAccessToken('expired');

    // Every list answers 401 however fresh the token, and every refresh
    // succeeds — the case that used to refresh and retry without end.
    global.fetch = jest.fn(async (url: unknown) =>
      String(url).includes('/auth/refresh')
        ? envelope({ accessToken: 'access-2', refreshToken: 'refresh-2', user: {} })
        : failure(401),
    ) as unknown as typeof fetch;

    await expect(api.envelope('/customer/orders')).rejects.toBeInstanceOf(ApiError);

    // The request, one refresh, one replay. Not an unbounded loop.
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(3);
  });

  it('clears a REJECTED refresh token and signals the session is lost', async () => {
    await sessionStore.setRefreshToken('refresh-dead');
    setAccessToken('expired');

    const lost = jest.fn();
    setSessionLostHandler(lost);

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(failure(401))
      .mockResolvedValueOnce(failure(401)); // the refresh itself is refused

    await expect(api.get('/customer/orders')).rejects.toBeInstanceOf(ApiError);

    expect(await sessionStore.getRefreshToken()).toBeNull();
    expect(lost).toHaveBeenCalled();
  });

  it('KEEPS the token when the refresh fails on the network', async () => {
    await sessionStore.setRefreshToken('refresh-1');
    setAccessToken('expired');

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(failure(401))
      .mockRejectedValueOnce(new TypeError('Network request failed'));

    await expect(api.get('/customer/orders')).rejects.toBeInstanceOf(ApiError);

    /**
     * A dropped connection says nothing about whether the session is valid.
     * Clearing here would sign people out every time they walked into a lift.
     */
    expect(await sessionStore.getRefreshToken()).toBe('refresh-1');
  });

  it('does not try to refresh an anonymous request', async () => {
    global.fetch = jest.fn().mockResolvedValue(failure(401));

    await expect(
      api.post('/auth/login', { email: 'a@b.test' }, { anonymous: true }),
    ).rejects.toBeInstanceOf(ApiError);

    // One call. A failed LOGIN must not trigger a refresh.
    expect((global.fetch as jest.Mock).mock.calls).toHaveLength(1);
  });
});

describe('nothing sensitive is logged', () => {
  it('keeps the token out of every console channel', async () => {
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => {}),
    );

    setAccessToken('super-secret-access-token');
    await sessionStore.setRefreshToken('super-secret-refresh-token');

    global.fetch = jest.fn().mockResolvedValue(failure(500));
    await api.post('/customer/orders', { shippingAddressId: 'a1' }).catch(() => {});

    const everything = spies
      .flatMap((spy) => spy.mock.calls.flat())
      .map((entry) => JSON.stringify(entry))
      .join(' ');

    expect(everything).not.toContain('super-secret-access-token');
    expect(everything).not.toContain('super-secret-refresh-token');

    spies.forEach((spy) => spy.mockRestore());
  });
});
