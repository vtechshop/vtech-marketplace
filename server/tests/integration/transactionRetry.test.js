import { describe, it, expect, vi, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { api, registerAndLogin, authed } from '../helpers/api.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import SellerVerification from '../../src/models/SellerVerification.js';
import SellerDocument from '../../src/models/SellerDocument.js';
import { satisfyVerification } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import { withTransaction } from '../../src/utils/withTransaction.js';
import * as sellerService from '../../src/services/seller.service.js';
import { ROLES } from '../../src/constants/roles.js';

/**
 * ==========================================================================
 *  TRANSACTION RETRY SAFETY
 * ==========================================================================
 *
 * `withTransaction` runs its callback ONE TO FOUR TIMES for a single logical
 * operation — MongoDB's `session.withTransaction` retries it internally on a
 * transient error, and the outer loop in `utils/withTransaction.js` retries up
 * to three times more. A callback must therefore produce the same result on
 * every attempt.
 *
 * THE DEFECT THESE SPECS EXIST FOR
 * --------------------------------
 * Three callbacks loaded a Mongoose document OUTSIDE themselves and mutated
 * that same in-memory object inside. When an attempt aborted, the database
 * write rolled back and the in-memory mutation did not — so the retry ran its
 * state-machine guard against a status the previous attempt had invented:
 *
 *     Cannot move Seller from UNDER_REVIEW to UNDER_REVIEW
 *
 * Found in a full-suite run, where the file before this one loads a large
 * catalogue and makes write conflicts likely. It reproduced as a flake and
 * looked like test pollution; it was an application defect.
 *
 * HOW THE RETRY IS PROVOKED
 * -------------------------
 * By making the FIRST attempt fail with a real `TransientTransactionError`,
 * which is what MongoDB raises for a write conflict. Nothing is stubbed inside
 * the services: the failure is injected at the transaction boundary, so the
 * service runs its own code twice exactly as it would in production.
 */

/** The error shape MongoDB raises for a write conflict. */
function transientError() {
  const error = new Error('WriteConflict — simulated');
  error.errorLabels = ['TransientTransactionError'];
  error.hasErrorLabel = (label) => label === 'TransientTransactionError';
  return error;
}

/**
 * Make the next `session.withTransaction` throw transiently, once.
 *
 * Patched at `mongoose.startSession` so the service under test is untouched:
 * it calls `withTransaction` exactly as it always does, and the retry it sees
 * is the one the driver would have produced.
 */
function failFirstTransaction() {
  const real = mongoose.startSession.bind(mongoose);
  let alreadyFailed = false;
  let attempts = 0;

  const spy = vi.spyOn(mongoose, 'startSession').mockImplementation(async (...args) => {
    const session = await real(...args);
    const realWithTransaction = session.withTransaction.bind(session);

    session.withTransaction = async (fn, ...rest) => {
      attempts += 1;
      if (!alreadyFailed) {
        alreadyFailed = true;
        // Run the callback so its in-memory mutations happen, THEN abort. That
        // is precisely the sequence that produced the defect.
        await realWithTransaction(async (...inner) => {
          await fn(...inner);
          throw transientError();
        }, ...rest).catch((error) => {
          if (!error?.errorLabels?.includes('TransientTransactionError')) throw error;
          throw error;
        });
        return undefined;
      }
      return realWithTransaction(fn, ...rest);
    };

    return session;
  });

  return {
    get attempts() {
      return attempts;
    },
    restore: () => spy.mockRestore(),
  };
}

/**
 * An administrator.
 *
 * ADMIN is NOT self-assignable through the public register endpoint — the
 * schema lists only CUSTOMER, B2B_BUYER, VENDOR and AFFILIATE, so the role is
 * granted directly and a fresh token is taken. The same shape
 * `sellerSuspension.api.test.js` uses; that guard is a feature, not an obstacle
 * to work around with a different endpoint.
 */
async function adminSession() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.ADMIN } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: session.email, password: session.password });
  return { ...session, token: login.body.data.accessToken };
}

/** A seller with one document, sitting at PENDING and ready to submit. */
async function pendingSeller() {
  /**
   * A plain customer, deliberately: this fixture registers the seller ITSELF,
   * a few lines down, because seller registration is part of what these specs
   * exercise. Asking the helper for a VENDOR would have it run
   * `/vendor/register` first, and the call below would then answer 409 —
   * the fixture would be testing the helper rather than the retry.
   */
  const vendor = await registerAndLogin();

  const registered = await authed(vendor.token)
    .post('/api/v1/vendor/register')
    .send({
      businessName: `Retry Co ${Date.now()}`,
      sellerType: 'WHOLESALER',
      contactPerson: 'A Person',
      businessEmail: `retry.${Date.now()}@example.test`,
      businessPhone: '+91 98765 43210',
      address: { line1: '1 Trade Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
    });

  expect(registered.status, JSON.stringify(registered.body)).toBe(201);
  const sellerId = registered.body.data.seller.id;

  await SellerDocument.create({
    seller: sellerId,
    uploadedBy: vendor.user.id,
    type: 'GST_CERTIFICATE',
    storage: { publicId: `retry/${sellerId}/gst`, resourceType: 'image', format: 'png' },
  });

  await satisfyVerification(sellerId, vendor.user.id);

  return { vendor, sellerId };
}

afterEach(() => vi.restoreAllMocks());

/* ========================================================================== *
 * The harness itself
 * ========================================================================== */

describe('the retry harness provokes a real retry', () => {
  it('runs the callback twice and still commits', async () => {
    const retry = failFirstTransaction();
    let runs = 0;

    const result = await withTransaction(async () => {
      runs += 1;
      return runs;
    }, { label: 'harness' });

    retry.restore();

    expect(runs, 'the callback did not run twice').toBe(2);
    expect(result).toBe(2);
  });
});

/* ========================================================================== *
 * submitVerification
 * ========================================================================== */

describe('submitVerification survives a transaction retry', () => {
  /**
   * THE REGRESSION. Before the fix this threw
   * `Cannot move Seller from UNDER_REVIEW to UNDER_REVIEW`, because the second
   * attempt read the status the first attempt had set in memory.
   */
  it('reloads the seller on the second attempt and commits', async () => {
    const { vendor, sellerId } = await pendingSeller();

    const before = await SellerProfile.findById(sellerId);
    expect(before.status).toBe('PENDING');

    const retry = failFirstTransaction();
    const response = await authed(vendor.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });
    retry.restore();

    expect(retry.attempts, 'no retry was provoked').toBeGreaterThan(1);
    expect(response.status, JSON.stringify(response.body)).toBe(201);

    const after = await SellerProfile.findById(sellerId);
    expect(after.status).toBe('UNDER_REVIEW');
  });

  /**
   * The aborted attempt must leave nothing behind. A second submission row
   * would mean the retry committed the first attempt's work as well as its own.
   */
  it('leaves exactly one submission, at round 1', async () => {
    const { vendor, sellerId } = await pendingSeller();

    const retry = failFirstTransaction();
    await authed(vendor.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });
    retry.restore();

    const rounds = await SellerVerification.find({ seller: sellerId });
    expect(rounds).toHaveLength(1);
    expect(rounds[0].round).toBe(1);
  });

  /** The guard still refuses what it always refused. */
  it('still refuses a seller who is not in a submittable state', async () => {
    const { vendor, sellerId } = await pendingSeller();

    await authed(vendor.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });

    const again = await authed(vendor.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/UNDER_REVIEW/);

    expect((await SellerProfile.findById(sellerId)).status).toBe('UNDER_REVIEW');
  });

  it('still refuses a submission with no documents', async () => {
    const { vendor, sellerId } = await pendingSeller();
    await SellerDocument.deleteMany({ seller: sellerId });

    const response = await authed(vendor.token).post('/api/v1/vendor/verification/submit').send({ acceptSellerTerms: true });

    expect(response.status).toBe(400);

    // The refusal names WHICH documents are missing rather than the word
    // "document": this fixture supplies every field, so these two are all that
    // is outstanding, and the message says exactly that.
    expect(response.body.message).toMatch(/GST certificate/i);
    expect(response.body.message).toMatch(/PAN card/i);
  });
});

/* ========================================================================== *
 * reviewVerification
 * ========================================================================== */

describe('reviewVerification survives a transaction retry', () => {
  async function submittedSeller() {
    const { vendor, sellerId } = await pendingSeller();
    const submitted = await authed(vendor.token)
      .post('/api/v1/vendor/verification/submit')
      .send({ acceptSellerTerms: true });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);

    const submission = await SellerVerification.findOne({ seller: sellerId }).sort({ round: -1 });
    return { sellerId, submissionId: submission._id.toString() };
  }

  /**
   * Before the fix this threw `Cannot move Seller from APPROVED to APPROVED` —
   * and, on the submission, would have reported "already decided" against its
   * own uncommitted write.
   */
  it('reloads both documents on the second attempt and commits', async () => {
    const admin = await adminSession();
    const { sellerId, submissionId } = await submittedSeller();

    const retry = failFirstTransaction();
    const reviewed = await authed(admin.token)
      .post(`/api/v1/admin/sellers/verifications/${submissionId}/review`)
      .send({ decision: 'APPROVED' });
    retry.restore();

    expect(retry.attempts, 'no retry was provoked').toBeGreaterThan(1);
    expect(reviewed.status, JSON.stringify(reviewed.body)).toBe(200);

    expect((await SellerProfile.findById(sellerId)).status).toBe('APPROVED');
    expect((await SellerVerification.findById(submissionId)).decision).toBe('APPROVED');
  });

  it('still refuses a decision on a submission that was already decided', async () => {
    const admin = await adminSession();
    const { submissionId } = await submittedSeller();

    const first = await authed(admin.token)
      .post(`/api/v1/admin/sellers/verifications/${submissionId}/review`)
      .send({ decision: 'APPROVED' });
    expect(first.status).toBe(200);

    const second = await authed(admin.token)
      .post(`/api/v1/admin/sellers/verifications/${submissionId}/review`)
      .send({ decision: 'REJECTED' });

    expect(second.status).toBe(400);
    expect(second.body.message).toMatch(/already decided/i);
  });

  /**
   * Concurrency, unchanged by the fix: two administrators deciding the same
   * submission at the same moment must produce ONE decision.
   */
  it('lets only one of two concurrent decisions through', async () => {
    const admin = await adminSession();
    const { sellerId, submissionId } = await submittedSeller();

    const [a, b] = await Promise.all([
      authed(admin.token)
        .post(`/api/v1/admin/sellers/verifications/${submissionId}/review`)
        .send({ decision: 'APPROVED' }),
      authed(admin.token)
        .post(`/api/v1/admin/sellers/verifications/${submissionId}/review`)
        .send({ decision: 'REJECTED' }),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);

    // Whichever won, the seller and the submission agree with each other.
    const seller = await SellerProfile.findById(sellerId);
    const submission = await SellerVerification.findById(submissionId);
    const expected = submission.decision === 'APPROVED' ? 'APPROVED' : 'REJECTED';
    expect(seller.status).toBe(expected);
  });

  /**
   * Validation is untouched, and it refuses BEFORE the service runs.
   *
   * 422 rather than 400: `reviewVerificationSchema` is a Zod enum applied by
   * the route's `validate()` middleware, so an unknown decision never reaches
   * the transaction at all. That is the stronger refusal of the two, and this
   * asserts it stayed that way.
   */
  it('still refuses an unknown decision, at the validation layer', async () => {
    const admin = await adminSession();
    const { sellerId, submissionId } = await submittedSeller();

    const response = await authed(admin.token)
      .post(`/api/v1/admin/sellers/verifications/${submissionId}/review`)
      .send({ decision: 'MAYBE' });

    expect(response.status).toBe(422);
    expect(response.body.code).toBe('VALIDATION_ERROR');

    // And nothing moved.
    expect((await SellerProfile.findById(sellerId)).status).toBe('UNDER_REVIEW');
    expect((await SellerVerification.findById(submissionId)).decision).toBe('PENDING');
  });
});

/* ========================================================================== *
 * The rule, stated as a test
 * ========================================================================== */

describe('a retried callback sees the database, not the previous attempt', () => {
  /**
   * The general property, isolated from any service: a document loaded INSIDE
   * the callback is re-read on every attempt, so the second attempt cannot see
   * the first attempt's mutations.
   */
  it('re-reads a document loaded inside the callback', async () => {
    const { sellerId } = await pendingSeller();
    const seen = [];

    const retry = failFirstTransaction();

    await withTransaction(async (session) => {
      const seller = await SellerProfile.findById(sellerId).session(session);
      seen.push(seller.status);
      seller.status = 'UNDER_REVIEW';
      await seller.save({ session });
    }, { label: 'reload-proof' });

    retry.restore();

    expect(seen, 'the second attempt did not start from database state').toEqual([
      'PENDING',
      'PENDING',
    ]);
    expect((await SellerProfile.findById(sellerId)).status).toBe('UNDER_REVIEW');
  });

  /**
   * And the counter-example, kept so the reason the fix was needed stays
   * legible: a document loaded OUTSIDE carries its mutation into the retry.
   * This asserts the HAZARD, not the application — nothing in `src/` does this
   * any more, and this is what would happen if something started to.
   */
  it('demonstrates the hazard: a document loaded outside carries its mutation', async () => {
    const { sellerId } = await pendingSeller();
    const outside = await SellerProfile.findById(sellerId);
    const seen = [];

    const retry = failFirstTransaction();

    await withTransaction(async (session) => {
      seen.push(outside.status);
      outside.status = 'UNDER_REVIEW';
      await outside.save({ session });
    }, { label: 'hazard-proof' }).catch(() => {});

    retry.restore();

    expect(seen[0]).toBe('PENDING');
    expect(seen[1], 'the retry saw the previous attempt’s mutation').toBe('UNDER_REVIEW');
  });
});
