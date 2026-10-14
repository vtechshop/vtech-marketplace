import { decideGate } from '../src/auth/navigationGate';
import { destinationAfterSignIn, returnPath, safeNext } from '../src/auth/returnPath';

/**
 * ==========================================================================
 *  SENT TO SIGN IN, AND BROUGHT BACK
 * ==========================================================================
 *
 * The website's ProtectedRoute + GuestRoute + Login, as the app does it:
 *
 *   signed out on a protected screen  ->  sign-in, carrying the real address
 *   signed in on a sign-in screen     ->  that address (or Home)
 *
 * Nothing here grants anything — every screen still asks the server — but a
 * wrong answer is an order that cannot be reopened, or a session carried to
 * somewhere it should not go. So both halves are pinned down.
 */

const ID = '507f1f77bcf86cd799439011';

describe('the address to come back to', () => {
  it('is the real path, not the file it matched', () => {
    expect(returnPath(`/order/${ID}`, { id: ID }, ['order', '[id]'])).toBe(`/order/${ID}`);
    expect(returnPath(`/vendor/order/${ID}`, { id: ID }, ['vendor', 'order', '[id]'])).toBe(
      `/vendor/order/${ID}`,
    );
  });

  it('keeps what is after the question mark — the order a payment is for', () => {
    expect(returnPath('/checkout/payment', { orderId: ID }, ['checkout', 'payment'])).toBe(
      `/checkout/payment?orderId=${ID}`,
    );
  });

  it('keeps a query value EVEN WHEN it equals a word in the path', () => {
    // A search for "products" on /b2b/products is still a search.
    expect(returnPath('/b2b/products', { q: 'products' }, ['b2b', 'products'])).toBe(
      '/b2b/products?q=products',
    );
    // ...and a query value equal to the id in the path is still a query value.
    expect(returnPath(`/order/${ID}`, { id: ID, highlight: ID }, ['order', '[id]'])).toBe(
      `/order/${ID}?highlight=${ID}`,
    );
  });

  it('keeps every query value, encoded, and a fragment', () => {
    expect(
      returnPath(
        '/b2b/rfq/new',
        { productId: ID, quantity: '12', note: 'a b&c', '#': 'lines' },
        ['b2b', 'rfq', 'new'],
      ),
    ).toBe(`/b2b/rfq/new?productId=${ID}&quantity=12&note=a%20b%26c#lines`);
  });

  it('does not carry the sign-in screen’s own parameter, or a catch-all’s segments', () => {
    expect(returnPath(`/order/${ID}`, { id: ID, next: '/elsewhere' }, ['order', '[id]'])).toBe(
      `/order/${ID}`,
    );
    expect(returnPath('/docs/a/b', { rest: 'a/b' }, ['docs', '[...rest]'])).toBe('/docs/a/b');
  });

  it('is always a path inside the app', () => {
    expect(returnPath('//evil.example', {}, [])).toBe('/');
    expect(returnPath('https://evil.example', {}, [])).toBe('/');
  });
});

describe('a return address is followed only if it is plainly inside the app', () => {
  it.each([
    `/order/${ID}`,
    `/checkout/payment?orderId=${ID}`,
    '/b2b/rfqs?view=action',
    '/notifications/preferences#push',
    '/(tabs)/orders',
  ])('%s is followed', (next) => {
    expect(safeNext(next)).toBe(next);
    expect(destinationAfterSignIn(next)).toBe(next);
  });

  it.each([
    ['another site', 'https://evil.example/orders'],
    ['a scheme-relative address', '//evil.example/orders'],
    ['a backslash variant of one', '/\\evil.example'],
    ['a scheme dressed as a path', '/x://evil.example'],
    ['a custom scheme', 'marketplace://orders'],
    ['a relative path', 'orders'],
    ['an empty string', ''],
    ['a control character', '/orders\n/x'],
    ['not a string', ['/orders'] as unknown as string],
    ['nothing', undefined as unknown as string],
  ])('%s is refused, and sign-in goes Home instead', (_what, next) => {
    expect(safeNext(next)).toBeNull();
    expect(destinationAfterSignIn(next)).toBe('/(tabs)');
  });
});

describe('the gate', () => {
  const base = { isRestoring: false, pathname: '/', params: {} };

  it('decides nothing until the stored session has been read', () => {
    expect(
      decideGate({ ...base, isRestoring: true, isAuthenticated: false, segments: ['admin', 'users'], pathname: '/admin/users' }),
    ).toEqual({ kind: 'stay' });
  });

  it.each([
    [['order', '[id]'], `/order/${ID}`, { id: ID }, `/order/${ID}`],
    [['checkout', 'payment'], '/checkout/payment', { orderId: ID }, `/checkout/payment?orderId=${ID}`],
    [['admin', 'users'], '/admin/users', {}, '/admin/users'],
    [['vendor', 'rfq', '[id]'], `/vendor/rfq/${ID}`, { id: ID }, `/vendor/rfq/${ID}`],
    [['b2b', 'rfqs'], '/b2b/rfqs', { view: 'action' }, '/b2b/rfqs?view=action'],
    [['notifications', 'index'], '/notifications', { scope: 'vendor' }, '/notifications?scope=vendor'],
  ])('sends a signed-out visitor on %j to sign in, carrying %s', (segments, pathname, params, next) => {
    expect(decideGate({ ...base, isAuthenticated: false, segments, pathname, params })).toEqual({
      kind: 'sign-in',
      next,
    });
  });

  it.each([[['(tabs)', 'index']], [['product', '[id]']], [['legal', 'terms']], [['(auth)', 'login']], [['contact']]])(
    'leaves a signed-out visitor on the public screen %j alone',
    (segments) => {
      expect(decideGate({ ...base, isAuthenticated: false, segments })).toEqual({ kind: 'stay' });
    },
  );

  it('moves a signed-in visitor off a sign-in screen to where they were going', () => {
    expect(
      decideGate({
        ...base,
        isAuthenticated: true,
        segments: ['(auth)', 'login'],
        pathname: '/login',
        params: { next: `/checkout/payment?orderId=${ID}` },
      }),
    ).toEqual({ kind: 'leave-sign-in', to: `/checkout/payment?orderId=${ID}` });
  });

  it('…or Home, when nothing was being carried or it is not safe to follow', () => {
    const on = { ...base, isAuthenticated: true, segments: ['(auth)', 'login'], pathname: '/login' };
    expect(decideGate({ ...on, params: {} })).toEqual({ kind: 'leave-sign-in', to: '/(tabs)' });
    expect(decideGate({ ...on, params: { next: '//evil.example' } })).toEqual({
      kind: 'leave-sign-in',
      to: '/(tabs)',
    });
  });

  /**
   * THE RACE. After a successful sign-in two things navigate: the sign-in
   * screen (to `destinationAfterSignIn(next)`) and this gate (which sees a
   * signed-in visitor still on a sign-in screen). Their ORDER is a matter of
   * render timing and cannot be fixed from here — so what is fixed is that they
   * agree. Whichever runs second sends the visitor to the place the first
   * already did, never to Home over the top of an order.
   *
   * This proves the two DECISIONS agree. It does not prove what the navigator
   * does with two replaces in a row; that needs the device.
   */
  it.each([
    `/order/${ID}`,
    `/checkout/payment?orderId=${ID}`,
    '/b2b/rfq/new?productId=1&quantity=12',
    undefined,
    'https://evil.example',
  ])('and the sign-in screen send a signed-in visitor to the SAME place (next = %s)', (next) => {
    const gate = decideGate({
      ...base,
      isAuthenticated: true,
      segments: ['(auth)', 'login'],
      pathname: '/login',
      params: next === undefined ? {} : { next },
    });
    expect(gate).toEqual({ kind: 'leave-sign-in', to: destinationAfterSignIn(next) });
  });
});
