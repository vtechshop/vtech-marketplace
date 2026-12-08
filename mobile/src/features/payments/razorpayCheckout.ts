import {
  AppState,
  NativeModules,
  Platform,
  TurboModuleRegistry,
  type AppStateStatus,
  type NativeEventSubscription,
} from 'react-native';
import { ApiError, api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { PaymentDTO, RazorpayCheckoutDetails } from '../../api/types';

/**
 * ==========================================================================
 *  RAZORPAY STANDARD CHECKOUT — the native side
 * ==========================================================================
 *
 * THE SERVER DECIDES WHETHER ANYTHING WAS PAID. NOTHING IN THIS FILE DOES.
 * A success callback is evidence, handed to the server to check. A closed
 * window, an error and a timeout are not verdicts at all. No path here marks a
 * payment paid, failed or cancelled, and none releases stock.
 *
 * WHY THIS LIVES OUTSIDE REACT
 * ----------------------------
 * The buyer may have paid by the time the screen that opened Checkout is gone.
 * A callback must still reach the server, so opening, the one-at-a-time guard
 * and verification belong to the app, not to a component's lifetime.
 *
 * WHAT react-native-razorpay@3.0.0 ACTUALLY DOES (read from its source)
 * ---------------------------------------------------------------------
 *   - `open(options, onSuccess, onError)` adds GLOBAL listeners for
 *     `Razorpay::PAYMENT_SUCCESS` / `PAYMENT_ERROR`, and any one event removes
 *     ALL of them. A listener left by an earlier open therefore fires on a later
 *     result, so every result is routed here by its own order id.
 *   - On Android with no current Activity, `open` RETURNS SILENTLY: no event,
 *     ever. Nothing about the call reveals it, so a watchdog does.
 *   - Android has no `RazorpayEventEmitter` module. The JS falls back to
 *     `NativeModules` and receives events through `RCTDeviceEventEmitter`.
 *   - Android reports a closed window as `onPaymentError` code 0
 *     (`Checkout.PAYMENT_CANCELED`). iOS's codes live in a closed framework, so
 *     iOS never tells a cancellation from an error here.
 *   - `MainActivity` is `singleTask`: relaunching from the home screen can tear
 *     Checkout down with the payment still in progress at a UPI app. That is
 *     one more reason a closed window proves nothing.
 *
 * THE CALLBACK IS NEVER LOGGED OR STORED. It is held in memory only, for as long
 * as the server has not answered about it.
 */

/** Android's `Checkout.PAYMENT_CANCELED`, read from standard-core 1.7.22. */
const ANDROID_PAYMENT_CANCELED = 0;

/** Module name of the SDK's native side, on both platforms. */
const NATIVE_MODULE = 'RNRazorpayCheckout';

/** The server's codes for a callback that was invalid (`razorpay.provider.js`). */
const REJECTED_REASONS = new Set([
  'SIGNATURE_MISMATCH',
  'ORDER_MISMATCH',
  'INCOMPLETE_RESPONSE',
  'NOT_INITIATED',
]);

/** The statuses that are an answer. Anything else, known or not, is still open. */
const TERMINAL = ['PAID', 'REFUNDED', 'FAILED', 'CANCELLED'];

/** Every wait is bounded. Mutable only so that tests need not sit through them. */
export const CHECKOUT_TIMINGS = {
  /** Android: Checkout should have covered the app by now. */
  launchMs: 8_000,
  /** Android: the app is back, and a result should have arrived by now. */
  returnGraceMs: 6_000,
  /** Nothing holds the one-at-a-time guard longer than this. */
  ceilingMs: 20 * 60_000,
  /** Verification is idempotent on the server, so a lost request is resent. */
  verifyRetryDelaysMs: [1_500, 4_000] as readonly number[],
  /** How long the status is polled after something happened. */
  pollWindowMs: 120_000,
};

/* ========================================================================== *
 * The server's checkout block
 * ========================================================================== */

/** Is this the server's checkout block, complete enough to open? */
export function isUsableCheckout(
  checkout: RazorpayCheckoutDetails | null | undefined,
): checkout is RazorpayCheckoutDetails {
  return Boolean(
    checkout &&
      typeof checkout.keyId === 'string' &&
      checkout.keyId.startsWith('rzp_') &&
      typeof checkout.orderId === 'string' &&
      /^order_\w+$/.test(checkout.orderId) &&
      Number.isInteger(checkout.amount) &&
      checkout.amount > 0 &&
      typeof checkout.currency === 'string' &&
      checkout.currency.length > 0,
  );
}

/**
 * The options native Checkout opens with: the server's values, renamed.
 *
 * The amount travels as a string, as the SDK's own example sends it. Its Android
 * bridge reads every JS number as a double, and paise should not take that trip.
 */
export function toNativeOptions(checkout: RazorpayCheckoutDetails): Record<string, unknown> {
  const prefill: Record<string, string> = {};
  for (const key of ['name', 'email', 'contact'] as const) {
    const value = checkout.prefill?.[key];
    if (typeof value === 'string' && value) prefill[key] = value;
  }

  const options: Record<string, unknown> = {
    key: checkout.keyId,
    order_id: checkout.orderId,
    amount: String(checkout.amount),
    currency: checkout.currency,
    prefill,
  };
  if (typeof checkout.name === 'string' && checkout.name) options.name = checkout.name;
  if (typeof checkout.description === 'string' && checkout.description) {
    options.description = checkout.description;
  }
  return options;
}

/* ========================================================================== *
 * The native module
 * ========================================================================== */

interface NativeCheckout {
  open(
    options: Record<string, unknown>,
    onSuccess: (data: unknown) => void,
    onError: (data: unknown) => void,
  ): unknown;
}

/**
 * The SDK, or null where it is not linked (Expo Go). There is no fallback: a
 * build without the native module says so and takes no payment.
 *
 * Required lazily because the SDK's module scope throws on iOS when unlinked.
 */
function loadNativeCheckout(): NativeCheckout | null {
  try {
    const linked = TurboModuleRegistry.get(NATIVE_MODULE) ?? NativeModules[NATIVE_MODULE];
    if (!linked) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sdk = require('react-native-razorpay');
    const checkout = (sdk?.default ?? sdk) as NativeCheckout | undefined;
    return typeof checkout?.open === 'function' ? checkout : null;
  } catch {
    return null;
  }
}

/* ========================================================================== *
 * State, one entry per payment attempt
 * ========================================================================== */

export type CheckoutStage = 'ready' | 'opening' | 'open' | 'verifying' | 'awaiting';

/** What the last Checkout came to, in this app's words. Never a payment status. */
export type CheckoutNotice =
  | 'dismissed'
  | 'checkout_error'
  | 'no_result'
  | 'not_opened'
  | 'unavailable'
  | 'invalid'
  | 'read_failed'
  | 'unconfirmed'
  | 'rejected'
  | 'mismatch'
  | 'refused'
  | 'offline';

export interface CheckoutState {
  stage: CheckoutStage;
  notice: CheckoutNotice | null;
  /**
   * Money may have moved and the server has not said what became of it. While
   * this is true nothing offers to pay again or to cancel.
   */
  hold: boolean;
  /**
   * The server has just created this attempt and Checkout has never been shown
   * for it, so no money can have moved. The ONLY state in which Checkout opens.
   * Once shown, a closed window proves nothing, and the same order is not offered
   * again: it could take a second payment while the first is still settling.
   */
  openable: boolean;
}

interface CheckoutProof {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface VerifyAnswer {
  verified: boolean;
  reason?: string | null;
  payment?: PaymentDTO;
}

interface Entry {
  state: CheckoutState;
  orderId: string | null;
  proof: CheckoutProof | null;
  /** Razorpay payment ids the server has given a final answer about. */
  answered: Set<string>;
  verifying: boolean;
  /** A closed attempt's held callback has been offered as a late capture. */
  triedLate: boolean;
  /** Checkout has been handed to the native side for this attempt. */
  launched: boolean;
  onServerAnswer: ((payment: PaymentDTO) => void) | null;
}

interface LaunchSession {
  paymentId: string;
  leftForeground: boolean;
  launchTimer: ReturnType<typeof setTimeout> | null;
  returnTimer: ReturnType<typeof setTimeout> | null;
  ceilingTimer: ReturnType<typeof setTimeout> | null;
  appState: NativeEventSubscription | null;
}

const IDLE: CheckoutState = { stage: 'ready', notice: null, hold: false, openable: false };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
/** The one Checkout that may be open, across every screen. */
let active: LaunchSession | null = null;
/** A tap is reading the attempt before opening; a second tap must not get in. */
let reserved: string | null = null;

function ensureEntry(paymentId: string): Entry {
  let entry = entries.get(paymentId);
  if (!entry) {
    entry = {
      state: IDLE,
      orderId: null,
      proof: null,
      answered: new Set(),
      verifying: false,
      triedLate: false,
      launched: false,
      onServerAnswer: null,
    };
    entries.set(paymentId, entry);
  }
  return entry;
}

/**
 * The server answered "created", not "reused": this attempt is brand new. An
 * attempt found any other way (a resume, a relaunch, a reused one) may have been
 * opened before, on this device or another, and is never marked.
 */
export function markAttemptFresh(paymentId: string): void {
  const entry = ensureEntry(paymentId);
  if (!entry.launched) patch(paymentId, { openable: true });
}

function patch(paymentId: string, next: Partial<CheckoutState>): void {
  const entry = ensureEntry(paymentId);
  entry.state = { ...entry.state, ...next };
  listeners.forEach((listener) => listener());
}

export function subscribeToCheckout(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCheckoutState(paymentId: string | null | undefined): CheckoutState {
  return (paymentId && entries.get(paymentId)?.state) || IDLE;
}

/* ========================================================================== *
 * One Checkout at a time
 * ========================================================================== */

/** Stop watching the open Checkout, and hand back what it was. */
function closeSession(): LaunchSession | null {
  const session = active;
  if (!session) return null;
  active = null;
  for (const timer of [session.launchTimer, session.returnTimer, session.ceilingTimer]) {
    if (timer) clearTimeout(timer);
  }
  session.appState?.remove();
  return session;
}

function endSession(notice: CheckoutNotice): void {
  const session = closeSession();
  if (session) patch(session.paymentId, { stage: 'ready', notice });
}

function onAppStateChange(session: LaunchSession, next: AppStateStatus): void {
  if (active !== session) return;

  if (next !== 'active') {
    session.leftForeground = true;
    if (session.launchTimer) clearTimeout(session.launchTimer);
    session.launchTimer = null;
    if (session.returnTimer) clearTimeout(session.returnTimer);
    session.returnTimer = null;
    if (getCheckoutState(session.paymentId).stage === 'opening') {
      patch(session.paymentId, { stage: 'open' });
    }
    return;
  }

  /**
   * Android only. Checkout is an Activity of its own, so this app is `active`
   * again only once it has gone, and its result should follow at once. On iOS
   * Checkout is presented inside this app and says nothing through AppState.
   */
  if (Platform.OS === 'android' && session.leftForeground && !session.returnTimer) {
    session.returnTimer = setTimeout(() => {
      if (active === session) endSession('no_result');
    }, CHECKOUT_TIMINGS.returnGraceMs);
  }
}

/**
 * Claim the guard for a tap, before the attempt is read from the server.
 * Synchronous, so a double tap cannot slip between two renders.
 */
export function reserveCheckout(paymentId: string): boolean {
  if (active || reserved) return false;
  const current = getCheckoutState(paymentId);
  if (current.hold || !current.openable) return false;
  reserved = paymentId;
  patch(paymentId, { stage: 'opening', notice: null });
  return true;
}

export function cancelReservation(paymentId: string, notice: CheckoutNotice | null = null): void {
  if (reserved !== paymentId) return;
  reserved = null;
  patch(paymentId, { stage: 'ready', notice });
}

export type OpenOutcome = 'opened' | 'busy' | 'refused' | 'invalid' | 'unavailable';

/** Open Checkout for one brand-new attempt. Called only from an explicit tap. */
export function openCheckout(input: {
  paymentId: string;
  checkout: RazorpayCheckoutDetails | null | undefined;
  onServerAnswer: (payment: PaymentDTO) => void;
}): OpenOutcome {
  const { paymentId, checkout, onServerAnswer } = input;

  if (active || (reserved && reserved !== paymentId)) return 'busy';
  reserved = null;

  const entry = ensureEntry(paymentId);
  if (entry.state.hold) {
    patch(paymentId, { stage: 'awaiting' });
    return 'busy';
  }
  // The guard itself, not only a hidden button.
  if (!entry.state.openable) {
    patch(paymentId, { stage: 'ready' });
    return 'refused';
  }
  entry.onServerAnswer = onServerAnswer;

  if (!isUsableCheckout(checkout)) {
    patch(paymentId, { stage: 'ready', notice: 'invalid' });
    return 'invalid';
  }

  const native = loadNativeCheckout();
  if (!native) {
    patch(paymentId, { stage: 'ready', notice: 'unavailable' });
    return 'unavailable';
  }

  entry.orderId = checkout.orderId;

  const session: LaunchSession = {
    paymentId,
    leftForeground: false,
    launchTimer: null,
    returnTimer: null,
    ceilingTimer: null,
    appState: null,
  };
  active = session;
  session.appState = AppState.addEventListener('change', (next) => onAppStateChange(session, next));
  session.ceilingTimer = setTimeout(() => {
    if (active === session) endSession('no_result');
  }, CHECKOUT_TIMINGS.ceilingMs);

  entry.launched = true;
  if (Platform.OS === 'android') {
    /**
     * The silent no-op: with no Activity, the app never leaves the foreground.
     * Probable, not proven (a very slow launch looks the same), so it is treated
     * as unresolved and the attempt is not offered again.
     */
    session.launchTimer = setTimeout(() => {
      if (active === session && !session.leftForeground) endSession('no_result');
    }, CHECKOUT_TIMINGS.launchMs);
    patch(paymentId, { stage: 'opening', notice: null, openable: false });
  } else {
    patch(paymentId, { stage: 'open', notice: null, openable: false });
  }

  // The JS call itself failed, so no Checkout was ever shown: still safe to try.
  const neverLaunched = () => {
    if (active !== session) return;
    entry.launched = false;
    endSession('not_opened');
    patch(paymentId, { openable: true });
  };

  try {
    // With callbacks the SDK's promise never resolves. It can only reject, when
    // the native call throws.
    const returned = native.open(toNativeOptions(checkout), onNativeSuccess, onNativeError);
    Promise.resolve(returned).catch(neverLaunched);
  } catch {
    neverLaunched();
  }
  return 'opened';
}

/**
 * The buyer can tap this screen, so no Checkout is covering it. Lets go of a
 * Checkout that never appeared or never answered. It claims nothing about the
 * payment, and a late result is still handled.
 */
export function releaseCheckout(paymentId: string): void {
  if (active?.paymentId === paymentId) endSession('no_result');
}

/* ========================================================================== *
 * Native results
 * ========================================================================== */

function paymentForOrder(orderId: string | null): string | null {
  if (!orderId) return null;
  for (const [paymentId, entry] of entries) {
    if (entry.orderId === orderId) return paymentId;
  }
  return null;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

function onNativeSuccess(data: unknown): void {
  const response = (data ?? {}) as Record<string, unknown>;
  const orderId = text(response.razorpay_order_id);
  const razorpayPaymentId = text(response.razorpay_payment_id);
  const signature = text(response.razorpay_signature);

  const session = closeSession();
  const paymentId = paymentForOrder(orderId);

  // A listener left by an earlier open, answering for that earlier attempt.
  if (session && paymentId && session.paymentId !== paymentId) {
    patch(session.paymentId, { stage: 'ready', notice: 'no_result' });
  }

  if (!paymentId) {
    if (!session) return;
    // Names an order this attempt did not open: never sent to the server as its proof.
    if (orderId) {
      patch(session.paymentId, { stage: 'ready', notice: 'mismatch' });
    } else {
      patch(session.paymentId, { stage: 'awaiting', notice: 'unconfirmed', hold: true });
    }
    return;
  }

  // Checkout says it took the payment but the proof is incomplete, so only the
  // gateway's webhook can settle it. Paying again is not offered meanwhile.
  if (!razorpayPaymentId || !signature) {
    patch(paymentId, { stage: 'awaiting', notice: 'unconfirmed', hold: true });
    return;
  }

  const entry = ensureEntry(paymentId);
  if (
    entry.answered.has(razorpayPaymentId) ||
    entry.proof?.razorpay_payment_id === razorpayPaymentId
  ) {
    return;
  }

  entry.proof = {
    razorpay_order_id: orderId!,
    razorpay_payment_id: razorpayPaymentId,
    razorpay_signature: signature,
  };
  void submitProof(paymentId);
}

function onNativeError(data: unknown): void {
  const session = closeSession();
  if (!session) return;
  const code = (data as { code?: unknown } | null)?.code;
  const notice: CheckoutNotice =
    Platform.OS === 'android' && code !== ANDROID_PAYMENT_CANCELED ? 'checkout_error' : 'dismissed';
  patch(session.paymentId, { stage: 'ready', notice });
}

/* ========================================================================== *
 * Verification
 * ========================================================================== */

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Not an answer about the payment: the request may be sent again. */
const canResend = (error: unknown) =>
  error instanceof ApiError &&
  (error.isRetryable || error.isUnauthorized || error.status === 408 || error.status === 429);

function applyAnswer(paymentId: string, sent: CheckoutProof, answer: VerifyAnswer): void {
  const entry = ensureEntry(paymentId);
  const settled = Boolean(answer.payment && TERMINAL.includes(answer.payment.status));
  const rejected = !answer.verified && REJECTED_REASONS.has(answer.reason ?? '');

  if (answer.verified || rejected || settled) {
    entry.answered.add(sent.razorpay_payment_id);
    if (entry.proof?.razorpay_payment_id === sent.razorpay_payment_id) entry.proof = null;
    patch(paymentId, {
      stage: 'ready',
      notice: rejected && !settled ? 'rejected' : null,
      hold: false,
    });
  } else {
    // Not captured yet, or the gateway could not be asked. The proof is kept.
    patch(paymentId, { stage: 'awaiting', notice: 'unconfirmed', hold: true });
  }

  if (answer.payment) entry.onServerAnswer?.(answer.payment);
}

/** Send the callback's three fields to the server, a bounded number of times. */
async function submitProof(paymentId: string): Promise<void> {
  const entry = ensureEntry(paymentId);
  if (!entry.proof || entry.verifying) return;

  const sent = entry.proof;
  entry.verifying = true;
  patch(paymentId, { stage: 'verifying', notice: null, hold: true });

  const delays = CHECKOUT_TIMINGS.verifyRetryDelaysMs;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const answer = await api.post<VerifyAnswer>(ENDPOINTS.customer.payments.verify(paymentId), {
        providerPayload: sent,
      });
      applyAnswer(paymentId, sent, answer);
      break;
    } catch (error) {
      if (canResend(error) && attempt < delays.length) {
        await pause(delays[attempt]);
        continue;
      }
      if (canResend(error)) {
        // Unreachable. The proof is kept and sent again on resume or on a check.
        patch(paymentId, { stage: 'awaiting', notice: 'offline', hold: true });
      } else {
        // Refused (an amount or currency mismatch). Resending changes nothing,
        // but money may have moved, so paying again is still not offered.
        entry.answered.add(sent.razorpay_payment_id);
        if (entry.proof?.razorpay_payment_id === sent.razorpay_payment_id) entry.proof = null;
        patch(paymentId, { stage: 'awaiting', notice: 'refused', hold: true });
      }
      break;
    }
  }

  entry.verifying = false;
  if (entry.proof && entry.proof.razorpay_payment_id !== sent.razorpay_payment_id) {
    void submitProof(paymentId);
  }
}

/** Send a callback the server has not answered about yet. Safe to call any time. */
export function retryVerification(paymentId: string): void {
  const entry = entries.get(paymentId);
  if (entry?.proof && !entry.verifying) void submitProof(paymentId);
}

/**
 * The server's status has settled. PAID ends everything. A closed attempt may
 * still be a late capture, so a held callback is offered to the server once
 * before the buyer is allowed to start again.
 */
export function reconcileCheckout(paymentId: string, status: string): void {
  const entry = entries.get(paymentId);
  if (!entry || !TERMINAL.includes(status)) return;

  if (status === 'PAID' || status === 'REFUNDED') {
    entry.proof = null;
    if (!entry.verifying && (entry.state.hold || entry.state.stage === 'awaiting')) {
      patch(paymentId, { stage: 'ready', notice: null, hold: false });
    }
    return;
  }

  if (entry.proof && !entry.verifying && !entry.triedLate) {
    entry.triedLate = true;
    void submitProof(paymentId);
  } else if (!entry.proof && !entry.verifying && entry.state.hold) {
    patch(paymentId, { stage: 'ready', notice: null, hold: false });
  }
}

/** Tests only: a clean slate between cases. */
export function resetCheckoutForTests(): void {
  closeSession();
  reserved = null;
  entries.clear();
  listeners.clear();
}
