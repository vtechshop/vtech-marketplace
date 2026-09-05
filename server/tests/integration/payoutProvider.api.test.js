import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import razorpayx from '../../src/services/payout/providers/razorpayx.provider.js';
import {
  PROVIDER_PAYOUT_STATUS,
  BENEFICIARY_STATUS,
} from '../../src/services/payout/provider.contract.js';
import { availablePayoutProviders } from '../../src/services/payout/providers/index.js';
import {
  capturedEvents,
  clearCapturedEvents,
} from '../../src/observability/providers/memory.provider.js';

/**
 * ==========================================================================
 *  RAZORPAYX PAYOUT ADAPTER
 * ==========================================================================
 *
 * One rule dominates this file:
 *
 *   UNKNOWN IS NOT FAILED.
 *
 * Every payout rail eventually times out, and when it does the money may or may
 * not have moved. FAILED lets the service return the amount to payable and pay
 * it again — twice. SUCCEEDED means a seller is never paid while our records
 * say they were. UNKNOWN keeps the claim, stops automatic retries, and waits.
 *
 * Most of the specs below exist to prove that no code path takes a shortcut
 * around it.
 *
 * Not verified against RazorpayX — see the adapter header and
 * `PROVIDER_SANDBOX_VERIFIED`. Of the three rails, this is the one where that
 * gap matters most: an unverified payment adapter fails visibly, because nobody
 * can check out. An unverified payout adapter can fail while claiming success.
 */

const KEY_ID = 'rzpx_test_abcdefgh';
const KEY_SECRET = 'razorpayx-test-secret-value';
const SOURCE_ACCOUNT = '2323230000000001';

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const mockFetch = (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl);

const timeoutFetch = () =>
  mockFetch((_url, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }),
  );

const payout = (overrides = {}) => ({
  _id: '65f0c0ffee0c0ffee0c0ffe1',
  payeeType: 'SELLER',
  providerReference: 'pout_RZPX1',
  ...overrides,
});

const IDEMPOTENCY_KEY = 'seller-payout:65f0c0ffee0c0ffee0c0ffe1';

const transferArgs = (overrides = {}) => ({
  payout: payout(),
  beneficiaryId: 'fa_RZPX1',
  amount: 125_000,
  currency: 'INR',
  idempotencyKey: IDEMPOTENCY_KEY,
  ...overrides,
});

beforeEach(() => clearCapturedEvents());
afterEach(() => vi.restoreAllMocks());

describe('registration', () => {
  it('is registered and satisfies the five-function contract', () => {
    expect(availablePayoutProviders()).toContain('razorpayx');
    for (const fn of ['registerBeneficiary', 'transfer', 'verify', 'cancel']) {
      expect(typeof razorpayx[fn], `${fn} missing`).toBe('function');
    }
  });
});

/* ========================================================================== *
 * registerBeneficiary — the only function that sees an account number
 * ========================================================================== */

describe('registerBeneficiary', () => {
  it('exchanges bank details for a token and returns only the token', async () => {
    mockFetch(async (url) =>
      url.includes('/contacts')
        ? jsonResponse(200, { id: 'cont_1' })
        : jsonResponse(200, { id: 'fa_RZPX9' }),
    );

    const result = await razorpayx.registerBeneficiary({
      accountHolderName: 'Chitra Kumar',
      accountNumber: '000123456789',
      ifsc: 'HDFC0001234',
      payeeRef: 'seller-1',
    });

    expect(result.beneficiaryId).toBe('fa_RZPX9');
    expect(result.status).toBe(BENEFICIARY_STATUS.VERIFIED);
    // The account number must never come back out.
    expect(JSON.stringify(result)).not.toContain('000123456789');
  });

  /**
   * THE GUARANTEE THIS FUNCTION EXISTS TO KEEP.
   *
   * It is the only place in the system that handles a full account number, and
   * it must not leak it into a log — including on the failure path, which is
   * exactly where a careless implementation would log the request to help
   * debugging.
   */
  it('never logs the account number, even when the call fails', async () => {
    mockFetch(async () => jsonResponse(500, { error: { description: 'rail down' } }));

    await razorpayx.registerBeneficiary({
      accountHolderName: 'Chitra Kumar',
      accountNumber: '000123456789',
      ifsc: 'HDFC0001234',
      payeeRef: 'seller-1',
    });

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain('000123456789');
    expect(printed).not.toContain('HDFC0001234');
    expect(printed).not.toContain(KEY_SECRET);
  });

  /**
   * REJECTED is a statement about the seller's bank details and is shown to
   * them. Saying it because our network hiccuped would tell a seller their
   * account is invalid when it is fine — so a transport failure is PENDING.
   */
  it('reports a transport failure as PENDING, not REJECTED', async () => {
    mockFetch(async () => jsonResponse(503, {}));

    const result = await razorpayx.registerBeneficiary({
      accountHolderName: 'Chitra Kumar',
      accountNumber: '000123456789',
      ifsc: 'HDFC0001234',
    });

    expect(result.status).toBe(BENEFICIARY_STATUS.PENDING);
    expect(result.beneficiaryId).toBeNull();
  });

  it('reports a rail refusal as REJECTED, with the reason the seller needs', async () => {
    mockFetch(async (url) =>
      url.includes('/contacts')
        ? jsonResponse(200, { id: 'cont_1' })
        : jsonResponse(400, { error: { description: 'ifsc is invalid' } }),
    );

    const result = await razorpayx.registerBeneficiary({
      accountHolderName: 'Chitra Kumar',
      accountNumber: '000123456789',
      ifsc: 'NOPE',
    });

    expect(result.status).toBe(BENEFICIARY_STATUS.REJECTED);
    expect(result.failure).toMatch(/ifsc is invalid/i);
  });

  it('does not create a fund account when the contact call failed', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(400, { error: { description: 'bad name' } }));

    await razorpayx.registerBeneficiary({
      accountHolderName: '',
      accountNumber: '000123456789',
      ifsc: 'HDFC0001234',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

/* ========================================================================== *
 * transfer
 * ========================================================================== */

describe('transfer', () => {
  it('sends the claimed amount and our source account, with the idempotency key', async () => {
    const fetchSpy = mockFetch(async () =>
      jsonResponse(200, { id: 'pout_1', status: 'processing' }),
    );

    const result = await razorpayx.transfer(transferArgs());

    const [url, options] = fetchSpy.mock.calls[0];
    const body = JSON.parse(options.body);

    expect(url).toBe('https://api.razorpay.com/v1/payouts');
    expect(options.headers['X-Payout-Idempotency']).toBe(IDEMPOTENCY_KEY);
    expect(body.amount).toBe(125_000);
    // OUR account funds the transfer; the destination is a token.
    expect(body.account_number).toBe(SOURCE_ACCOUNT);
    expect(body.fund_account_id).toBe('fa_RZPX1');

    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.PROCESSING);
    expect(result.providerReference).toBe('pout_1');
  });

  it('reports a processed transfer as SUCCEEDED', async () => {
    mockFetch(async () => jsonResponse(200, { id: 'pout_1', status: 'processed' }));

    const result = await razorpayx.transfer(transferArgs());
    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.SUCCEEDED);
  });

  /**
   * ==========================================================================
   *  THE MOST IMPORTANT SPECS IN THE FILE
   * ==========================================================================
   */

  it('reports a TIMEOUT as UNKNOWN — never FAILED', async () => {
    timeoutFetch();

    const result = await razorpayx.transfer(transferArgs());

    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.UNKNOWN);
    expect(result.failure).toMatch(/unknown/i);
  });

  it('reports a network error as UNKNOWN', async () => {
    mockFetch(async () => {
      throw new TypeError('socket hang up');
    });

    expect((await razorpayx.transfer(transferArgs())).status).toBe(PROVIDER_PAYOUT_STATUS.UNKNOWN);
  });

  /**
   * A 5xx from a PAYMENT RAIL is UNKNOWN, where the same code from a mail API
   * is a plain transient failure. A 500 can arrive after the instruction was
   * accepted and before the response was written; the cost of being wrong is an
   * email nobody got versus a seller paid twice.
   */
  it.each([500, 502, 503, 429])('reports a %i as UNKNOWN, unlike the email rail', async (status) => {
    mockFetch(async () => jsonResponse(status, {}));

    const result = await razorpayx.transfer(transferArgs());
    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.UNKNOWN);
  });

  /**
   * A definitive 4xx refusal IS safe to call FAILED — nothing moved, so the
   * service can return the amount to payable.
   */
  it.each([400, 401, 403, 422])('reports a %i refusal as FAILED', async (status) => {
    mockFetch(async () => jsonResponse(status, { error: { description: 'invalid fund account' } }));

    const result = await razorpayx.transfer(transferArgs());

    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.FAILED);
    expect(result.failure).toMatch(/invalid fund account/i);
  });

  /**
   * NEVER RETRIED. The idempotency key would make a retry safe in principle,
   * and it is still not done: the HTTP layer cannot distinguish "refused" from
   * "accepted, response lost", and the call that moves money is the wrong place
   * to be clever. Recovery is `verify()`, which asks rather than guesses.
   */
  it('never retries a transfer, whatever went wrong', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(503, {}));

    await razorpayx.transfer(transferArgs());

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  /**
   * A rail state nobody taught this code must not return money to payable.
   */
  it('treats an unrecognised rail status as PROCESSING, never FAILED or SUCCEEDED', async () => {
    mockFetch(async () => jsonResponse(200, { id: 'pout_1', status: 'quantum_superposition' }));

    expect((await razorpayx.transfer(transferArgs())).status).toBe(
      PROVIDER_PAYOUT_STATUS.PROCESSING,
    );
  });

  it('refuses to run without an idempotency key rather than inventing one', async () => {
    await expect(razorpayx.transfer(transferArgs({ idempotencyKey: null }))).rejects.toThrow(
      /idempotency key/i,
    );
  });

  it('refuses when there is no registered destination', async () => {
    const result = await razorpayx.transfer(transferArgs({ beneficiaryId: null }));

    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.FAILED);
    expect(result.failure).toMatch(/no registered payout destination/i);
  });

  /**
   * The same payout retried by the service presents the SAME key, which is what
   * makes RazorpayX return the original transfer instead of sending a second.
   * The key is derived from the payout id, so this asserts the adapter does not
   * mutate or regenerate it.
   */
  it('presents an unchanged key across two calls for the same payout', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'pout_1', status: 'queued' }));

    await razorpayx.transfer(transferArgs());
    await razorpayx.transfer(transferArgs());

    const keys = fetchSpy.mock.calls.map(([, options]) => options.headers['X-Payout-Idempotency']);
    expect(keys).toEqual([IDEMPOTENCY_KEY, IDEMPOTENCY_KEY]);
  });
});

/* ========================================================================== *
 * verify — how an UNKNOWN is resolved
 * ========================================================================== */

describe('verify', () => {
  it('asks the rail and reports what it says', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'pout_1', status: 'processed' }));

    const result = await razorpayx.verify({ payout: payout({ providerReference: 'pout_1' }) });

    expect(fetchSpy.mock.calls[0][0]).toContain('/payouts/pout_1');
    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.SUCCEEDED);
    expect(result.providerStatus).toBe('processed');
  });

  it('reports a rail-side failure as FAILED, so the money can go back to payable', async () => {
    mockFetch(async () =>
      jsonResponse(200, { id: 'pout_1', status: 'failed', failure_reason: 'account closed' }),
    );

    const result = await razorpayx.verify({ payout: payout() });

    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.FAILED);
    expect(result.failure).toBe('account closed');
  });

  /**
   * Failing to CHECK is not evidence about the payout. It stays UNKNOWN, and
   * reconciliation asks again later.
   */
  it('stays UNKNOWN when the rail cannot be asked', async () => {
    timeoutFetch();

    expect((await razorpayx.verify({ payout: payout() })).status).toBe(
      PROVIDER_PAYOUT_STATUS.UNKNOWN,
    );
  });

  /**
   * The honest dead end. A transfer that timed out before returning an id has
   * nothing to look up, and RazorpayX has no endpoint resolving an idempotency
   * key to a payout — so a human with the dashboard genuinely is the next step,
   * and saying so beats guessing.
   */
  it('says a human is needed when there is no reference to look up', async () => {
    const result = await razorpayx.verify({ payout: payout({ providerReference: null }) });

    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.UNKNOWN);
    expect(result.failure).toMatch(/human/i);
  });

  it('retries a read, because a read moves nothing', async () => {
    let calls = 0;
    const fetchSpy = mockFetch(async () => {
      calls += 1;
      return calls === 1 ? jsonResponse(503, {}) : jsonResponse(200, { id: 'p', status: 'processed' });
    });

    const result = await razorpayx.verify({ payout: payout() });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(PROVIDER_PAYOUT_STATUS.SUCCEEDED);
  });
});

/* ========================================================================== *
 * cancel
 * ========================================================================== */

describe('cancel', () => {
  it('reports a successful cancellation', async () => {
    mockFetch(async () => jsonResponse(200, { id: 'pout_1', status: 'cancelled' }));

    expect(await razorpayx.cancel({ payout: payout() })).toMatchObject({ cancelled: true });
  });

  /**
   * "Too late" is a legitimate answer, not an error — RazorpayX only cancels a
   * payout that is still queued.
   */
  it('reports "too late" as not cancelled rather than as a failure', async () => {
    mockFetch(async () => jsonResponse(400, { error: { description: 'payout already processed' } }));

    const result = await razorpayx.cancel({ payout: payout() });

    expect(result.cancelled).toBe(false);
    expect(result.failure).toMatch(/already processed/i);
  });

  /**
   * The safe assumption about a cancellation we could not confirm is that it
   * did not happen.
   */
  it('assumes a timed-out cancellation did NOT happen', async () => {
    timeoutFetch();

    expect((await razorpayx.cancel({ payout: payout() })).cancelled).toBe(false);
  });

  it('does not call the rail with no reference', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, {}));

    const result = await razorpayx.cancel({ payout: payout({ providerReference: null }) });

    expect(result.cancelled).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/* ========================================================================== *
 * Credentials
 * ========================================================================== */

describe('credentials', () => {
  it('authenticates with HTTP Basic over the payout key pair', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'p', status: 'queued' }));

    await razorpayx.transfer(transferArgs());

    const [, options] = fetchSpy.mock.calls[0];
    const decoded = Buffer.from(options.headers.Authorization.split(' ')[1], 'base64').toString();
    expect(decoded).toBe(`${KEY_ID}:${KEY_SECRET}`);
  });

  it('refuses to move money without full credentials', async () => {
    const saved = process.env.PAYOUT_ACCOUNT_NUMBER;
    delete process.env.PAYOUT_ACCOUNT_NUMBER;
    vi.resetModules();

    try {
      const fresh = (await import('../../src/services/payout/providers/razorpayx.provider.js'))
        .default;

      await expect(fresh.transfer(transferArgs())).rejects.toThrow(/not configured/i);
    } finally {
      process.env.PAYOUT_ACCOUNT_NUMBER = saved;
      vi.resetModules();
    }
  });

  it('never puts a credential into a log or a telemetry event', async () => {
    mockFetch(async () => jsonResponse(401, { error: { description: 'unauthorised' } }));

    await razorpayx.transfer(transferArgs());

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain(KEY_SECRET);
    expect(printed).not.toContain(Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64'));
    expect(printed).not.toContain(SOURCE_ACCOUNT);
  });
});
