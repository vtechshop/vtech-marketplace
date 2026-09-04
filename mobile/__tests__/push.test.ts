import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import {
  configureAndroidChannel,
  requestPushPermission,
  resolveNotificationLink,
} from '../src/features/notifications/push';
import { ENDPOINTS } from '../src/api/endpoints';

/**
 * ==========================================================================
 *  MOBILE PUSH  (Phase P C11)
 * ==========================================================================
 *
 * The client half: permission, registration shape, de-registration, and the
 * one thing a notification payload must never be able to do — send the app
 * somewhere it should not go.
 *
 * Delivery itself is asserted on the SERVER (`push.api.test.js`), because that
 * is where the decisions are. Duplicating them here with a mocked provider
 * would prove only that the mock works.
 */

describe('C10 — a notification payload cannot redirect the app', () => {
  /**
   * The server already builds and validates the link when the notification is
   * created. This is the sink-side half, and it exists because a payload
   * arrives from outside the app's control: a provider, a proxy, or a row
   * written before that validation existed.
   */
  it.each([
    ['javascript:alert(document.cookie)', 'script execution'],
    ['//evil.example/steal', 'protocol-relative — leaves the app'],
    ['https://evil.example/order/1', 'absolute external URL'],
    ['marketplace://order/1', 'a scheme, even our own'],
    ['orders/1', 'not rooted, so ambiguous'],
    ['', 'empty'],
  ])('refuses %s (%s)', (link) => {
    expect(resolveNotificationLink(link)).toBeNull();
  });

  it.each(['/orders/abc123', '/product/xyz789', '/b2b/quotation/q1'])(
    'follows the in-app path %s',
    (link) => {
      expect(resolveNotificationLink(link)).toBe(link);
    },
  );

  it('refuses a missing or non-string link', () => {
    expect(resolveNotificationLink(null)).toBeNull();
    expect(resolveNotificationLink(undefined)).toBeNull();
  });
});

describe('C11 — permission', () => {
  beforeEach(() => jest.clearAllMocks());

  it('does not ask on a simulator, where there is nothing to register', async () => {
    (Device as unknown as { isDevice: boolean }).isDevice = false;

    const result = await requestPushPermission();

    expect(result.granted).toBe(false);
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();

    (Device as unknown as { isDevice: boolean }).isDevice = true;
  });

  it('does not re-ask when permission was already granted', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: true,
      canAskAgain: false,
    });

    const result = await requestPushPermission();

    expect(result.granted).toBe(true);
    // iOS gives an app one chance. Asking again when the answer is already yes
    // is wasted, and asking again after a no is not permitted at all.
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('does not ask again once the user has permanently declined', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: false,
      canAskAgain: false,
    });

    const result = await requestPushPermission();

    expect(result.granted).toBe(false);
    expect(result.canAskAgain).toBe(false);
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('asks when it may, and reports the answer', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: false,
      canAskAgain: true,
    });
    (Notifications.requestPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: true,
      canAskAgain: false,
    });

    expect((await requestPushPermission()).granted).toBe(true);
  });
});

describe('C11 — the Android channel', () => {
  it('is a no-op off Android, and sets a PRIVATE channel on it', async () => {
    /**
     * jest-expo runs with a single Platform, so this asserts the branch that
     * applies and the guarantee that matters either way: if a channel IS
     * created, its contents are hidden on a locked screen.
     *
     * An order total or a payout amount on a lock screen is a disclosure to
     * whoever happens to be holding the phone.
     */
    await expect(configureAndroidChannel()).resolves.toBeUndefined();

    const calls = (Notifications.setNotificationChannelAsync as jest.Mock).mock.calls;
    for (const [, config] of calls) {
      expect(config.lockscreenVisibility).toBe(
        Notifications.AndroidNotificationVisibility.PRIVATE,
      );
    }
  });
});

describe('C8 — the device endpoints the app calls', () => {
  it('registers and removes through the SHARED notification router', () => {
    // One registration covers every role the person holds: a vendor who is
    // also a shopper has one handset and one inbox, not three registrations.
    expect(ENDPOINTS.customer.notifications.devices).toBe('/customer/notifications/devices');
    expect(ENDPOINTS.customer.notifications.device('abc')).toBe(
      '/customer/notifications/devices/abc',
    );
  });

  it('addresses a device by KEY, never by token', () => {
    // A delete request must not carry anything that could be used to send a
    // notification. The key is a non-reversible handle.
    const path = ENDPOINTS.customer.notifications.device('0123456789abcdef0123456789abcdef');
    expect(path).not.toContain('ExponentPushToken');
    expect(path).toMatch(/\/devices\/[a-f0-9]{32}$/);
  });
});
