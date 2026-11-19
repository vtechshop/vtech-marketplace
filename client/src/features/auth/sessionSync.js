/**
 * Telling the other tabs of this browser that the session changed.
 *
 * Every tab shares one refresh cookie but keeps its own access token and its
 * own cached data. Without this, signing out in one tab left the others showing
 * — and able to keep fetching — the previous account's private pages until
 * their token ran out, and signing in as somebody else in one tab was found out
 * by the others only when they next renewed.
 *
 * Messages carry what happened and, for a sign-in, the account id — never a
 * token and never personal details. BroadcastChannel where the browser has it;
 * otherwise a `storage` event, written and removed at once so nothing lingers.
 *
 *   { type: 'signed-out' }
 *   { type: 'signed-in', userId }
 */

const CHANNEL = 'vtech-auth';
const STORAGE_EVENT_KEY = 'vtech.auth.event';
const LOGOUT_PENDING_KEY = 'vtech.auth.logoutPending';

export function openSessionChannel(onMessage) {
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event) => onMessage(event.data);
    return {
      post: (message) => {
        try {
          channel.postMessage(message);
        } catch {
          /* a closed channel: the other tabs find out on their next request */
        }
      },
      close: () => channel.close(),
    };
  }

  const onStorage = (event) => {
    if (event.key !== STORAGE_EVENT_KEY || !event.newValue) return;
    try {
      onMessage(JSON.parse(event.newValue));
    } catch {
      /* not ours */
    }
  };
  window.addEventListener('storage', onStorage);

  return {
    post: (message) => {
      try {
        // A nonce, so the same message twice in a row still fires an event.
        window.localStorage.setItem(STORAGE_EVENT_KEY, JSON.stringify({ ...message, nonce: Math.random() }));
        window.localStorage.removeItem(STORAGE_EVENT_KEY);
      } catch {
        /* storage blocked: the other tabs find out on their next request */
      }
    },
    close: () => window.removeEventListener('storage', onStorage),
  };
}

/**
 * A sign-out the server never heard about.
 *
 * When `/auth/logout` cannot be reached, this browser is signed out at once, but
 * the refresh cookie is still live on the server, and the next page load would
 * quietly restore the session from it. This flag (a bare marker, no data) makes
 * the next load ask the server to end that session instead of restoring it.
 */
export function markLogoutPending() {
  try {
    window.localStorage.setItem(LOGOUT_PENDING_KEY, '1');
  } catch {
    /* storage blocked: nothing more can be done from here */
  }
}

export function clearLogoutPending() {
  try {
    window.localStorage.removeItem(LOGOUT_PENDING_KEY);
  } catch {
    /* nothing to clear */
  }
}

export function isLogoutPending() {
  try {
    return window.localStorage.getItem(LOGOUT_PENDING_KEY) === '1';
  } catch {
    return false;
  }
}
