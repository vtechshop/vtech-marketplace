/**
 * Loads Razorpay Standard Checkout — `checkout.js` — into the page, once.
 *
 * WHY A LOADER AND NOT A <script> TAG IN index.html
 * -------------------------------------------------
 * Most visitors never pay online, and a third-party script on every page is a
 * third-party script on the sign-in page too. So it is fetched only when a buyer
 * is about to open Checkout, and only from Razorpay's own published address.
 *
 * THE RULES IT KEEPS
 * ------------------
 *   - ONE script element and ONE network load, however many components ask: the
 *     promise is shared, and an element already on the page is reused rather
 *     than duplicated.
 *   - A failed load is not cached. The element is removed and the promise
 *     forgotten, so the next request is a genuine retry — not the same rejected
 *     promise handed back for ever.
 *   - Its own listeners are removed when the load settles, either way.
 *   - It carries NO key, test or live. The script is only the SDK; which
 *     merchant key opens it comes from the server with each attempt
 *     (`payment.checkout.keyId`), and nothing about a payment is configured here.
 *
 * Content-Security-Policy: none is set by this application today (index.html
 * has no CSP meta tag and vercel.json sends no headers), so nothing is relaxed
 * to make this work. Should one be added, Checkout needs `script-src` and
 * `frame-src` for Razorpay's own origins — and never `unsafe-inline` or
 * `unsafe-eval`, which this loader does not require.
 */

export const RAZORPAY_CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

/** How long a load may take before it is treated as failed and may be retried. */
const LOAD_TIMEOUT_MS = 20_000;

let pending = null;

const existingElement = () =>
  document.querySelector(`script[src="${RAZORPAY_CHECKOUT_SRC}"]`);

/**
 * @returns {Promise<Function>} resolves to `window.Razorpay`, the Checkout
 *   constructor; rejects with an Error when the script cannot be loaded.
 */
export function loadRazorpayCheckout({ timeoutMs = LOAD_TIMEOUT_MS } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout can only be loaded in a browser.'));
  }
  if (typeof window.Razorpay === 'function') return Promise.resolve(window.Razorpay);
  if (pending) return pending;

  pending = new Promise((resolve, reject) => {
    let script = existingElement();
    const created = !script;
    if (created) {
      script = document.createElement('script');
      script.src = RAZORPAY_CHECKOUT_SRC;
      script.async = true;
    }

    let timer = null;

    function cleanup() {
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
      if (timer) clearTimeout(timer);
    }

    function fail(message) {
      cleanup();
      // Gone, so a retry adds a fresh element instead of waiting on a dead one.
      script.remove();
      pending = null;
      reject(new Error(message));
    }

    function onLoad() {
      if (typeof window.Razorpay === 'function') {
        cleanup();
        resolve(window.Razorpay);
      } else {
        fail('Razorpay Checkout loaded but did not start.');
      }
    }

    function onError() {
      fail('Razorpay Checkout could not be loaded.');
    }

    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);
    timer = setTimeout(() => fail('Razorpay Checkout took too long to load.'), timeoutMs);

    if (created) document.head.appendChild(script);
  });

  return pending;
}
