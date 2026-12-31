/**
 * Loads Cashfree's browser SDK — `cashfree.js` (v3) — into the page, once.
 *
 * The same rules as the Razorpay loader beside it (razorpayCheckoutScript.js):
 *
 *   - Fetched only when a buyer is about to open Cashfree Checkout, never on
 *     page load, and only from Cashfree's own published address.
 *   - ONE script element and ONE network load, however many components ask.
 *   - A failed load is not cached: the element is removed and the promise
 *     forgotten, so the next request is a genuine retry.
 *   - It carries NO credential. The SDK opens a checkout only with the
 *     `paymentSessionId` the SERVER created for one attempt
 *     (`payment.checkout.paymentSessionId`); the client id and secret never
 *     leave the server.
 *
 * Content-Security-Policy: none is set by this application today. Should one be
 * added, Cashfree needs `script-src` and `frame-src` for its own origins.
 */

export const CASHFREE_SDK_SRC = 'https://sdk.cashfree.com/js/v3/cashfree.js';

const LOAD_TIMEOUT_MS = 20_000;

let pending = null;

const existingElement = () => document.querySelector(`script[src="${CASHFREE_SDK_SRC}"]`);

/**
 * @returns {Promise<Function>} resolves to `window.Cashfree`, the SDK factory
 *   (`Cashfree({ mode })`); rejects with an Error when it cannot be loaded.
 */
export function loadCashfreeCheckout({ timeoutMs = LOAD_TIMEOUT_MS } = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Cashfree Checkout can only be loaded in a browser.'));
  }
  if (typeof window.Cashfree === 'function') return Promise.resolve(window.Cashfree);
  if (pending) return pending;

  pending = new Promise((resolve, reject) => {
    let script = existingElement();
    const created = !script;
    if (created) {
      script = document.createElement('script');
      script.src = CASHFREE_SDK_SRC;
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
      script.remove();
      pending = null;
      reject(new Error(message));
    }

    function onLoad() {
      if (typeof window.Cashfree === 'function') {
        cleanup();
        resolve(window.Cashfree);
      } else {
        fail('Cashfree Checkout loaded but did not start.');
      }
    }

    function onError() {
      fail('Cashfree Checkout could not be loaded.');
    }

    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);
    timer = setTimeout(() => fail('Cashfree Checkout took too long to load.'), timeoutMs);

    if (created) document.head.appendChild(script);
  });

  return pending;
}
