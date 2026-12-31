import { useCallback, useEffect, useRef, useState } from 'react';
import { loadCashfreeCheckout } from '@/features/payments/cashfreeCheckoutScript';

/**
 * Open Cashfree Checkout for ONE server-created attempt.
 *
 * The same contract as `useRazorpayCheckout`, so the payment page treats both
 * gateways alike:
 *
 *   open(checkout, { onSuccess, onDismiss })  →  Promise<boolean>
 *   phase: 'idle' | 'loading' | 'open',  loadError,  busy
 *
 * EVERYTHING IT OPENS WITH COMES FROM THE SERVER
 * ----------------------------------------------
 * `checkout` is `payment.checkout` exactly as the API sent it:
 * `{ gateway: 'cashfree', mode, paymentSessionId, orderId, amount, currency }`.
 * For a multi-seller checkout that is the GROUP's one session — one Cashfree
 * order for the whole amount, whichever order's part the page holds — so the
 * customer pays once. How it is split between sellers is never sent to the
 * browser and nothing here asks for it.
 *
 * WHAT IT NEVER DECIDES
 * ---------------------
 * Whether anything was paid. Cashfree's SDK resolves `checkout()` with
 * `paymentDetails` when the buyer finished — "irrespective of transaction
 * status" — so that only means "ask the server now": `onSuccess` hands the
 * server the Cashfree order id, and the server asks Cashfree itself. An `error`
 * (the window was closed, or something went wrong inside it) calls
 * `onDismiss`. Neither marks the attempt paid, failed or cancelled.
 *
 * ONE CHECKOUT AT A TIME: a ref guard refuses a second open while one is
 * loading or showing — a double click cannot open two.
 */

const MODES = ['sandbox', 'production'];

/** Is this the server's Cashfree checkout block, complete enough to open? */
export function isUsableCashfreeCheckout(checkout) {
  return Boolean(
    checkout
      && checkout.gateway === 'cashfree'
      && MODES.includes(checkout.mode)
      && typeof checkout.paymentSessionId === 'string' && checkout.paymentSessionId.length > 0
      && typeof checkout.orderId === 'string' && checkout.orderId.length > 0
      && Number.isInteger(checkout.amount) && checkout.amount > 0,
  );
}

export function useCashfreeCheckout() {
  const [phase, setPhase] = useState('idle');
  const [loadError, setLoadError] = useState(null);
  const opening = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const open = useCallback(async (checkout, { onSuccess, onDismiss } = {}) => {
    if (opening.current) return false;
    if (!isUsableCashfreeCheckout(checkout)) {
      setLoadError(new Error('This payment cannot be opened right now.'));
      return false;
    }

    opening.current = true;
    setLoadError(null);
    setPhase('loading');

    let Cashfree;
    try {
      Cashfree = await loadCashfreeCheckout();
    } catch (error) {
      opening.current = false;
      if (mounted.current) {
        setPhase('idle');
        setLoadError(error);
      }
      return false;
    }

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      opening.current = false;
      if (mounted.current) setPhase('idle');
    };

    let result;
    try {
      const sdk = Cashfree({ mode: checkout.mode });
      if (mounted.current) setPhase('open');
      result = sdk.checkout({
        paymentSessionId: checkout.paymentSessionId,
        // In the page, so the buyer returns here; a payment method that must
        // leave the page comes back to the server's own return path instead.
        redirectTarget: '_modal',
      });
    } catch (error) {
      release();
      if (mounted.current) setLoadError(error instanceof Error ? error : new Error('Cashfree Checkout could not be opened.'));
      return false;
    }

    Promise.resolve(result).then(
      (outcome) => {
        release();
        if (outcome?.paymentDetails) {
          // The Cashfree order id the SERVER opened — the only thing it may be told.
          onSuccess?.({ order_id: checkout.orderId });
        } else if (outcome?.redirect) {
          // Cashfree is taking the buyer to their bank; they come back to the
          // return path, where the page asks the server again.
        } else {
          onDismiss?.();
        }
      },
      () => {
        release();
        onDismiss?.();
      },
    );
    return true;
  }, []);

  return { open, phase, loadError, busy: phase !== 'idle' };
}
