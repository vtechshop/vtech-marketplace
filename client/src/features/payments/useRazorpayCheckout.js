import { useCallback, useEffect, useRef, useState } from 'react';
import { loadRazorpayCheckout } from '@/features/payments/razorpayCheckoutScript';

/**
 * Open Razorpay Standard Checkout for ONE server-created attempt.
 *
 * EVERYTHING IT OPENS WITH COMES FROM THE SERVER
 * ----------------------------------------------
 * `checkout` is `payment.checkout` exactly as the API sent it: the public key
 * id, the Razorpay order id the server opened, the amount in paise and the
 * currency it stored, a display name and description, and the buyer's own
 * prefill. Nothing is calculated, converted or chosen here. A browser that
 * altered any of it would only change what Razorpay shows — the server checks
 * the capture against what IT stored, and refuses anything else.
 *
 * WHAT IT NEVER DECIDES
 * ---------------------
 * Whether anything was paid. A success callback hands Razorpay's three fields
 * to `onSuccess` for the SERVER to verify; a dismissed window calls
 * `onDismiss`; a declined card inside the window calls `onPaymentFailed` while
 * the window stays open for another try. None of these marks the payment paid,
 * failed or cancelled — the screen asks the server what happened.
 *
 * ONE CHECKOUT AT A TIME
 * ----------------------
 * A guard (a ref, so a double click cannot slip between two renders) refuses a
 * second open while one is loading or showing, and is released when Checkout
 * reports success or dismissal — or when loading it fails.
 */

/** Is this the server's checkout block, complete enough to open? */
export function isUsableCheckout(checkout) {
  return Boolean(
    checkout
      && typeof checkout.keyId === 'string' && checkout.keyId.startsWith('rzp_')
      && typeof checkout.orderId === 'string' && checkout.orderId.startsWith('order_')
      && Number.isInteger(checkout.amount) && checkout.amount > 0
      && typeof checkout.currency === 'string' && checkout.currency.length > 0,
  );
}

/** The prefill Razorpay accepts, from the server's — and only the keys it sent. */
function prefillFrom(prefill) {
  const out = {};
  for (const key of ['name', 'email', 'contact']) {
    if (typeof prefill?.[key] === 'string' && prefill[key]) out[key] = prefill[key];
  }
  return out;
}

/**
 * @returns {{
 *   open: (checkout: object, handlers: { onSuccess?: Function, onDismiss?: Function, onPaymentFailed?: Function }) => Promise<boolean>,
 *   phase: 'idle'|'loading'|'open',
 *   loadError: Error|null,
 *   busy: boolean,
 * }}
 */
export function useRazorpayCheckout() {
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

  const open = useCallback(async (checkout, { onSuccess, onDismiss, onPaymentFailed } = {}) => {
    if (opening.current) return false;
    if (!isUsableCheckout(checkout)) {
      setLoadError(new Error('This payment cannot be opened right now.'));
      return false;
    }

    opening.current = true;
    setLoadError(null);
    setPhase('loading');

    let Razorpay;
    try {
      Razorpay = await loadRazorpayCheckout();
    } catch (error) {
      opening.current = false;
      if (mounted.current) {
        setPhase('idle');
        setLoadError(error);
      }
      return false;
    }

    // Released exactly once, by whichever ending Checkout reports first.
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      opening.current = false;
      if (mounted.current) setPhase('idle');
    };

    let instance;
    try {
      instance = new Razorpay({
        key: checkout.keyId,
        order_id: checkout.orderId,
        amount: checkout.amount,
        currency: checkout.currency,
        name: checkout.name,
        description: checkout.description,
        prefill: prefillFrom(checkout.prefill),
        // Every method enabled on the Razorpay account is offered inside
        // Checkout; nothing here narrows it to the one chosen on our page.
        handler: (response) => {
          release();
          // The three fields the server verifies, and nothing else of Razorpay's.
          onSuccess?.({
            razorpay_order_id: response?.razorpay_order_id,
            razorpay_payment_id: response?.razorpay_payment_id,
            razorpay_signature: response?.razorpay_signature,
          });
        },
        modal: {
          ondismiss: () => {
            release();
            onDismiss?.();
          },
        },
      });

      // A declined card: Checkout stays open so the buyer can try again on the
      // SAME order. Not a verdict on the attempt, so the guard is kept.
      instance.on?.('payment.failed', (response) => {
        onPaymentFailed?.({
          code: typeof response?.error?.code === 'string' ? response.error.code : null,
          description: typeof response?.error?.description === 'string' ? response.error.description : null,
        });
      });

      if (mounted.current) setPhase('open');
      instance.open();
      return true;
    } catch (error) {
      release();
      if (mounted.current) setLoadError(error instanceof Error ? error : new Error('Razorpay Checkout could not be opened.'));
      return false;
    }
  }, []);

  return { open, phase, loadError, busy: phase !== 'idle' };
}
