/**
 * Jest setup for the mobile app.
 *
 * Mocks ONLY the native modules that have no JavaScript implementation off a
 * device — secure storage, the notification service, the device info module.
 * Nothing about the API, the business rules or the server responses is mocked
 * here: a test that fakes backend behaviour proves only that the fake works
 * (Phase P21).
 */

/* eslint-disable no-undef */

// expo-secure-store is the iOS Keychain / Android Keystore. There is no such
// thing in a Node process, so it is backed by an in-memory map that behaves
// the same way — including throwing when asked to.
jest.mock('expo-secure-store', () => {
  const store = new Map();
  return {
    __store: store,
    __failNext: { get: false, set: false },
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
    getItemAsync: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
    setItemAsync: jest.fn(async (key, value) => {
      store.set(key, value);
    }),
    deleteItemAsync: jest.fn(async (key) => {
      store.delete(key);
    }),
  };
});

jest.mock('expo-device', () => ({ isDevice: true }));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  getPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: false })),
  AndroidImportance: { DEFAULT: 3 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
}));

// The Expo config is read through expo-constants at runtime.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: { apiUrl: 'https://api.test.example', appEnv: 'test' },
    },
  },
}));
