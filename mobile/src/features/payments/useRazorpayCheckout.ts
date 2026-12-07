import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import type { PaymentDTO } from '../../api/types';
import { PAYMENT_IN_FLIGHT, commerceKeys } from '../commerce/useCommerce';
import {
  CHECKOUT_TIMINGS,
  cancelReservation,
  getCheckoutState,
  isUsableCheckout,
  openCheckout,
  reconcileCheckout,
  releaseCheckout,
  reserveCheckout,
  retryVerification,
  subscribeToCheckout,
} from './razorpayCheckout';

/**
 * The payment screen's view of Razorpay Checkout.
 *
 * It holds no belief about whether money moved. It opens Checkout on a tap, and
 * after anything happens (Checkout closed, the app came back, a check was asked
 * for) it asks the SERVER again, for a bounded time.
 */

/** Poll for a limited window after something happened, then wait to be asked. */
export function useBoundedPoll() {
  const [active, setActive] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const restart = useCallback(() => {
    setActive(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setActive(false), CHECKOUT_TIMINGS.pollWindowMs);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return { active, restart };
}

interface RefetchResult {
  data?: { payment: PaymentDTO };
  isError: boolean;
}

export function useRazorpayCheckout(input: {
  payment: PaymentDTO | null;
  refetch: () => Promise<RefetchResult>;
  restartPoll: () => void;
}) {
  const { payment, refetch, restartPoll } = input;
  const queryClient = useQueryClient();

  const paymentId = payment?.provider === 'razorpay' ? payment.id : null;
  const serverStatus = paymentId ? payment!.status : null;

  const state = useSyncExternalStore(subscribeToCheckout, () => getCheckoutState(paymentId));

  const latestRefetch = useRef(refetch);
  useEffect(() => {
    latestRefetch.current = refetch;
  }, [refetch]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Read the server again, however this attempt was reached. */
  useEffect(() => {
    if (paymentId) restartPoll();
  }, [paymentId, restartPoll]);

  /** Coming back to the app: send anything unanswered, then ask what happened. */
  useEffect(() => {
    if (!paymentId) return undefined;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      retryVerification(paymentId);
      restartPoll();
      void latestRefetch.current();
    });
    return () => subscription.remove();
  }, [paymentId, restartPoll]);

  /** Checkout ended, or verification finished: the server has the answer. */
  const previousStage = useRef(state.stage);
  useEffect(() => {
    const before = previousStage.current;
    previousStage.current = state.stage;
    if (!paymentId || before === state.stage) return;
    if (before === 'opening' || before === 'open' || before === 'verifying') {
      restartPoll();
      void latestRefetch.current();
    }
  }, [state.stage, paymentId, restartPoll]);

  useEffect(() => {
    if (paymentId && serverStatus) reconcileCheckout(paymentId, serverStatus);
  }, [paymentId, serverStatus]);

  /**
   * Open Checkout, on a tap. The attempt is read first: it may have been paid or
   * closed since this screen last looked, and only a live attempt is opened.
   */
  const pay = useCallback(async () => {
    if (!paymentId || !reserveCheckout(paymentId)) return;

    let fresh: PaymentDTO | undefined;
    let failed = false;
    try {
      const result = await latestRefetch.current();
      fresh = result.data?.payment;
      failed = result.isError;
    } catch {
      failed = true;
    }

    if (!mounted.current) {
      // The buyer left while this was being read. Nothing opens on its own.
      cancelReservation(paymentId);
      return;
    }
    if (failed || !fresh) {
      cancelReservation(paymentId, 'read_failed');
      return;
    }
    if (fresh.status !== 'PENDING') {
      cancelReservation(paymentId);
      return;
    }

    openCheckout({
      paymentId,
      checkout: fresh.checkout,
      onServerAnswer: (answer) => {
        // The server's own record. Outlives this screen, as the query client does.
        queryClient.setQueryData(commerceKeys.payment(paymentId), { payment: answer });
        void queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
        void queryClient.invalidateQueries({ queryKey: commerceKeys.cart });
      },
    });
  }, [paymentId, queryClient]);

  /** "Check payment status": resend anything unanswered and poll again. */
  const recover = useCallback(() => {
    if (!paymentId) return;
    retryVerification(paymentId);
    restartPoll();
  }, [paymentId, restartPoll]);

  const release = useCallback(() => {
    if (paymentId) releaseCheckout(paymentId);
  }, [paymentId]);

  const live = Boolean(payment) && PAYMENT_IN_FLIGHT.includes(payment!.status);

  return {
    isRazorpay: Boolean(paymentId),
    state,
    usable: isUsableCheckout(payment?.checkout),
    // Only a brand-new attempt whose Checkout has never been shown.
    canPay:
      Boolean(paymentId) &&
      payment!.status === 'PENDING' &&
      isUsableCheckout(payment!.checkout) &&
      state.openable &&
      !state.hold,
    busy: Boolean(paymentId) && live && state.stage !== 'ready' && state.stage !== 'awaiting',
    pay,
    recover,
    release,
  };
}
