import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { authed, registerAndLogin } from '../helpers/api.js';
import SellerDocument from '../../src/models/SellerDocument.js';
import { satisfyVerification } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import { ROLES } from '../../src/constants/roles.js';

/**
 * ==========================================================================
 *  THE DASHBOARD NUMBER AND THE QUEUE BEHIND IT ARE THE SAME POPULATION
 * ==========================================================================
 *
 * The admin dashboard said "Seller applications: 8 — awaiting verification
 * review", with an Open button leading to a queue that said "Nothing to
 * review". Both were reporting honestly; they were reporting DIFFERENT THINGS.
 *
 *   · the card counted SellerProfile { status: PENDING | UNDER_REVIEW }
 *   · the queue listed SellerVerification { decision: PENDING }
 *
 * All eight were sellers who had registered and never submitted a document, so
 * there was nothing for a reviewer to open. Submitting is what creates the row
 * the queue lists — and what moves the profile to UNDER_REVIEW.
 *
 * These tests hold the two together. Every one of them asserts the card's
 * number against the queue's own total in the same breath, because a number on
 * a dashboard that links to a list is a promise about that list.
 */

const VENDOR = '/api/v1/vendor';
const ADMIN = '/api/v1/admin';

/** What `POST /vendor/register` wants, matching `vendor.api.test.js`. */
const sellerInput = (overrides = {}) => ({
  businessName: 'Queue Test Traders Pvt Ltd',
  sellerType: 'WHOLESALER',
  contactPerson: 'A Person',
  businessEmail: 'trade@example.test',
  businessPhone: '+91 98765 43210',
  gstNumber: '33ABCDE1234F1Z5',
  address: { line1: '1 Trade Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
  ...overrides,
});

/** An admin account, created directly since ADMIN is never self-assignable. */
async function adminSession() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.ADMIN } });
  return session;
}

/** A seller who has registered and sent nothing: profile PENDING, no submission. */
async function registeredSeller(overrides = {}) {
  const session = await registerAndLogin();
  const res = await authed(session.token).post(`${VENDOR}/register`).send(sellerInput(overrides));
  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  return { ...session, seller: res.body.data.seller };
}

/** A seller who has submitted: profile UNDER_REVIEW, one PENDING verification. */
async function submittedSeller() {
  const seller = await registeredSeller();

  // The whole mandatory checklist, not one certificate — see the helper.
  await satisfyVerification(seller.seller.id, seller.user.id);

  const submitted = await authed(seller.token).post(`${VENDOR}/verification/submit`).send({ acceptSellerTerms: true });
  if (submitted.status !== 201) {
    throw new Error(`submit failed: ${JSON.stringify(submitted.body)}`);
  }
  return seller;
}

/** What the dashboard card shows, and what the queue it links to holds. */
async function bothNumbers(adminToken) {
  const dashboard = await authed(adminToken).get(`${ADMIN}/dashboard`);
  expect(dashboard.status).toBe(200);

  const queue = await authed(adminToken).get(`${ADMIN}/sellers/verifications`);
  expect(queue.status).toBe(200);

  return {
    card: dashboard.body.data.summary.actionRequired.sellers,
    awaitingDocuments: dashboard.body.data.summary.people.sellersAwaitingDocuments,
    queueTotal: queue.body.meta?.pagination?.total ?? queue.body.data.length,
    rows: queue.body.data,
  };
}

describe('the seller queue card and the seller queue', () => {
  it('counts nothing when sellers have registered but sent no documents', async () => {
    const admin = await adminSession();
    await registeredSeller();
    await registeredSeller();
    await registeredSeller();

    const { card, queueTotal, awaitingDocuments } = await bothNumbers(admin.token);

    // The reported bug, inverted into an assertion: three PENDING profiles, and
    // a card that must not call any of them review work.
    expect(card, 'the card counted sellers who have not submitted anything').toBe(0);
    expect(queueTotal).toBe(0);
    expect(card).toBe(queueTotal);

    // They are not lost, though — they are counted as what they are.
    expect(awaitingDocuments).toBe(3);
  });

  it('counts exactly the applications a reviewer can open', async () => {
    const admin = await adminSession();
    await submittedSeller();
    await submittedSeller();
    await registeredSeller(); // no documents: not review work

    const { card, queueTotal, rows, awaitingDocuments } = await bothNumbers(admin.token);

    expect(card).toBe(2);
    expect(queueTotal).toBe(2);
    expect(rows).toHaveLength(2);
    expect(awaitingDocuments).toBe(1);
  });

  it('stops counting an application once it has been approved', async () => {
    const admin = await adminSession();
    await submittedSeller();

    const before = await bothNumbers(admin.token);
    expect(before.card).toBe(1);
    expect(before.queueTotal).toBe(1);

    const reviewed = await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${before.rows[0].id}/review`)
      .send({ decision: 'APPROVED', reviewNote: 'Documents in order' });
    expect(reviewed.status).toBeLessThan(400);

    const after = await bothNumbers(admin.token);
    expect(after.card, 'an approved application is still being counted').toBe(0);
    expect(after.queueTotal).toBe(0);
    expect(after.card).toBe(after.queueTotal);
  });

  it('stops counting an application once it has been rejected', async () => {
    const admin = await adminSession();
    await submittedSeller();
    const before = await bothNumbers(admin.token);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${before.rows[0].id}/review`)
      .send({ decision: 'REJECTED', reviewNote: 'Documents do not match the business' });

    const after = await bothNumbers(admin.token);
    expect(after.card).toBe(0);
    expect(after.queueTotal).toBe(0);
  });

  it('counts a seller sent back for changes as awaiting documents, not as review work', async () => {
    const admin = await adminSession();
    await submittedSeller();
    const before = await bothNumbers(admin.token);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${before.rows[0].id}/review`)
      .send({ decision: 'CHANGES_REQUIRED', changesRequested: ['GST certificate is unreadable'] });

    const after = await bothNumbers(admin.token);
    // The ball is back with the seller: nothing to review, but still in flight.
    expect(after.card).toBe(0);
    expect(after.queueTotal).toBe(0);
    expect(after.awaitingDocuments).toBe(1);
  });

  it('agrees with the queue even when the queue is paginated', async () => {
    const admin = await adminSession();
    await submittedSeller();
    await submittedSeller();
    await submittedSeller();

    const dashboard = await authed(admin.token).get(`${ADMIN}/dashboard`);
    const firstPage = await authed(admin.token)
      .get(`${ADMIN}/sellers/verifications`)
      .query({ page: 1, limit: 2 });

    expect(firstPage.status).toBe(200);
    expect(firstPage.body.data).toHaveLength(2);
    // The card counts the POPULATION, not the page — this is where a count
    // built from `items.length` would quietly disagree.
    expect(dashboard.body.data.summary.actionRequired.sellers).toBe(3);
    expect(firstPage.body.meta.pagination.total).toBe(3);
  });

  it('keeps the two in step through a full submit-and-decide cycle', async () => {
    const admin = await adminSession();
    await submittedSeller();
    await submittedSeller();

    let state = await bothNumbers(admin.token);
    expect(state.card).toBe(state.queueTotal);
    expect(state.card).toBe(2);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${state.rows[0].id}/review`)
      .send({ decision: 'APPROVED', reviewNote: 'Fine' });

    state = await bothNumbers(admin.token);
    expect(state.card).toBe(state.queueTotal);
    expect(state.card).toBe(1);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/verifications/${state.rows[0].id}/review`)
      .send({ decision: 'APPROVED', reviewNote: 'Also fine' });

    state = await bothNumbers(admin.token);
    expect(state.card).toBe(state.queueTotal);
    expect(state.card).toBe(0);
  });
});

describe('who may look at the queue', () => {
  it('serves an admin', async () => {
    const admin = await adminSession();
    const res = await authed(admin.token).get(`${ADMIN}/sellers/verifications`);
    expect(res.status).toBe(200);
  });

  it('refuses a customer', async () => {
    const customer = await registerAndLogin();
    const res = await authed(customer.token).get(`${ADMIN}/sellers/verifications`);
    expect(res.status).toBe(403);
  });

  it('refuses a seller — including one with an application in the queue', async () => {
    const seller = await submittedSeller();
    const res = await authed(seller.token).get(`${ADMIN}/sellers/verifications`);
    expect(res.status).toBe(403);
  });

  it('refuses a signed-out request', async () => {
    const seller = await submittedSeller();
    const res = await authed('not-a-token').get(`${ADMIN}/sellers/verifications`);
    expect(res.status).toBe(401);
    expect(seller.seller.id).toBeTruthy();
  });

  it('refuses a customer the dashboard too', async () => {
    const customer = await registerAndLogin();
    const res = await authed(customer.token).get(`${ADMIN}/dashboard`);
    expect(res.status).toBe(403);
  });
});
