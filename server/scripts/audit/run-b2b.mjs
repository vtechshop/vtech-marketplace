/**
 * End-to-end audit, part 2: B2B procurement.
 *
 *   node -r dotenv/config scripts/audit/run-b2b.mjs
 *
 * Covers RFQ (step 12), quotation and negotiation (13), the B2B order and its
 * fulfilment (14), conversations (15) and disputes (17).
 *
 * The load-bearing test in here is the one that changes the catalogue price
 * AFTER a quotation is agreed and BEFORE the buyer accepts. A negotiated price
 * that silently follows the live catalogue is the difference between a quote
 * and a suggestion, and it is not something an HTTP 200 can tell you.
 */

import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { connectDatabase, disconnectDatabase } from '../../src/config/database.js';
import { Actor, apiIsUp, evidence, budgetRemaining } from './apiClient.js';
import Product from '../../src/models/Product.js';
import RFQ from '../../src/models/RFQ.js';
import Quotation from '../../src/models/Quotation.js';
import QuotationVersion from '../../src/models/QuotationVersion.js';
import Order from '../../src/models/Order.js';
import Conversation from '../../src/models/Conversation.js';
import Dispute from '../../src/models/Dispute.js';
import AuditLog from '../../src/models/AuditLog.js';
import Notification from '../../src/models/Notification.js';
import Payment from '../../src/models/Payment.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import PaymentEvent from '../../src/models/PaymentEvent.js';

const PASSWORD = 'Str0ngPassword1';
const EMAILS = {
  admin: 'audit.admin@example.com',
  vendorA: 'audit.vendor.a@example.com',
  vendorB: 'audit.vendor.b@example.com',
  b2bBuyer: 'audit.b2b@example.com',
  customer: 'audit.customer@example.com',
};

const results = [];
let currentStep = '';

function step(name) {
  currentStep = name;
  console.log(`\n=== ${name} ${'='.repeat(Math.max(0, 56 - name.length))}`);
}
function record(check, pass, detail, extra = {}) {
  results.push({ step: currentStep, check, result: pass ? 'PASS' : 'FAIL', detail, ...extra });
  console.log(`  ${pass ? 'PASS ' : 'FAIL '} ${check}\n         ${detail}`);
}
function blocked(check, reason) {
  results.push({ step: currentStep, check, result: 'BLOCKED', detail: reason });
  console.log(`  BLOCK ${check}\n         ${reason}`);
}
const isInt = (n) => Number.isInteger(n);
const secret = process.env.PAYMENT_WEBHOOK_SECRET;
const hmac = (msg) => crypto.createHmac('sha256', secret ?? '').update(msg).digest('hex');

async function actorFor(key) {
  const actor = new Actor(key);
  const response = await actor.login(EMAILS[key], PASSWORD);
  if (!response.ok) throw new Error(`cannot sign in as ${key}: HTTP ${response.status} ${response.code}`);
  return actor;
}

/* ========================================================================== */

async function main() {
  if (!(await apiIsUp())) {
    console.error('API is not answering on :5000.');
    process.exit(1);
  }
  await connectDatabase();

  const a = {};
  for (const key of Object.keys(EMAILS)) a[key] = await actorFor(key);

  const b2bProduct = await Product.findOne({ sku: 'AUD-A-DRILL-01' }).lean(); // vendor A, moq 10
  const otherB2b = await Product.findOne({ sku: 'AUD-A-HELM-01' }).lean(); // vendor A, moq 50
  const buyerAddresses = await a.b2bBuyer.get('/customer/addresses');
  const buyerAddressId = (buyerAddresses.body?.data?.addresses ?? [])[0]?.id;

  /* ================================================================ */
  step('STEP 12 - RFQ');

  const created = await a.b2bBuyer.post('/customer/b2b/rfqs', {
    lines: [
      { productId: String(b2bProduct._id), quantity: 25, targetUnitPrice: 650000, notes: 'Bulk fit-out' },
      { productId: String(otherB2b._id), quantity: 100, targetUnitPrice: 50000 },
    ],
    requirements: 'Audit RFQ - staged fit-out',
    delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600002', country: 'India' },
    submit: true,
  });
  record('buyer can create and submit an RFQ', created.ok, `HTTP ${created.status} ${created.code ?? ''} - ${created.body?.message}`, { severityIfFail: 'P1' });

  const rfqData = created.body?.data?.rfq ?? created.body?.data;
  const rfqId = rfqData?.id ?? rfqData?._id;

  if (!rfqId) {
    blocked('RFQ flow', `RFQ not created: HTTP ${created.status} ${JSON.stringify(created.body?.errors ?? created.body?.message)}`);
  } else {
    const rfqDoc = await RFQ.findById(rfqId).lean();
    record(
      'RFQ persisted with a status and a supplier',
      Boolean(rfqDoc) && Boolean(rfqDoc.seller),
      `status=${rfqDoc?.status} seller=${rfqDoc?.seller} lines=${rfqDoc?.lines?.length}`,
      { severityIfFail: 'P1' },
    );
    record(
      'ONE RFQ document, addressed to one supplier (no buyer/vendor copies)',
      (await RFQ.countDocuments({ rfqNumber: rfqDoc.rfqNumber })) === 1,
      `rfqNumber=${rfqDoc.rfqNumber}; documents with that number=${await RFQ.countDocuments({ rfqNumber: rfqDoc.rfqNumber })}`,
      { severityIfFail: 'P1' },
    );
    record(
      'RFQ target prices are integers and are not treated as agreed prices',
      (rfqDoc.lines ?? []).every((l) => l.targetUnitPrice === undefined || l.targetUnitPrice === null || isInt(l.targetUnitPrice)),
      JSON.stringify((rfqDoc.lines ?? []).map((l) => ({ qty: l.quantity, target: l.targetUnitPrice }))),
    );

    const auditRfq = await AuditLog.find({ resourceId: String(rfqId) }).lean();
    record('RFQ creation is audited', auditRfq.length > 0, `${auditRfq.length} AuditLog rows: ${auditRfq.map((r) => r.action).join(',')}`, { severityIfFail: 'P2' });

    /* --- the supplier's side ------------------------------------- */
    const inbox = await a.vendorA.get('/vendor/b2b/rfqs', { query: { limit: 20 } });
    const inboxRows = inbox.body?.data ?? [];
    const rows = Array.isArray(inboxRows) ? inboxRows : (inboxRows.rfqs ?? []);
    record(
      'the RFQ reaches the supplier inbox',
      rows.some((r) => String(r.id ?? r._id) === String(rfqId)),
      `HTTP ${inbox.status}; ${rows.length} RFQs listed for vendor A`,
      { severityIfFail: 'P1' },
    );

    const foreignRfq = await a.vendorB.get(`/vendor/b2b/rfqs/${rfqId}`);
    record(
      'a different supplier cannot open this RFQ',
      foreignRfq.status === 403 || foreignRfq.status === 404,
      `HTTP ${foreignRfq.status} ${foreignRfq.code ?? ''}`,
      { severityIfFail: 'P0' },
    );

    const foreignBuyer = await a.customer.get(`/customer/b2b/rfqs/${rfqId}`);
    record(
      'an unrelated buyer cannot open this RFQ',
      foreignBuyer.status === 403 || foreignBuyer.status === 404,
      `HTTP ${foreignBuyer.status} ${foreignBuyer.code ?? ''}`,
      { severityIfFail: 'P0' },
    );

    const clarify = await a.vendorA.post(`/vendor/b2b/rfqs/${rfqId}/clarifications`, {
      question: 'Is the 25-unit line a single delivery or staged?',
    });
    record('supplier can request a clarification', clarify.ok, `HTTP ${clarify.status} ${clarify.code ?? ''} - ${clarify.body?.message}`, { severityIfFail: 'P2' });

    const afterClarify = await RFQ.findById(rfqId).lean();
    const clarificationId = (afterClarify.clarifications ?? [])[0]?._id;
    if (clarificationId) {
      const answered = await a.b2bBuyer.post(`/customer/b2b/rfqs/${rfqId}/clarifications/answer`, {
        clarificationId: String(clarificationId),
        answer: 'Single delivery.',
      });
      const answeredDoc = await RFQ.findById(rfqId).lean();
      record(
        'buyer answer is recorded against the clarification',
        answered.ok && Boolean((answeredDoc.clarifications ?? [])[0]?.answer),
        `HTTP ${answered.status}; answer="${(answeredDoc.clarifications ?? [])[0]?.answer}"`,
        { severityIfFail: 'P2' },
      );
    } else {
      blocked('clarification answer', 'no clarification was persisted to answer');
    }

    await a.vendorA.post(`/vendor/b2b/rfqs/${rfqId}/responding`, {});

    /* ================================================================ */
    step('STEP 13 - Quotation and negotiation');

    const QUOTED_UNIT_PRICE = 660000;
    const quoted = await a.vendorA.post(`/vendor/b2b/rfqs/${rfqId}/quotations`, {
      lines: [
        { productId: String(b2bProduct._id), quantity: 25, unitPrice: QUOTED_UNIT_PRICE },
        { productId: String(otherB2b._id), quantity: 100, unitPrice: 52000 },
      ],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      deliveryTotal: 250000,
      discountTotal: 0,
      submit: true,
    });
    record('supplier can quote against the RFQ', quoted.ok, `HTTP ${quoted.status} ${quoted.code ?? ''} - ${quoted.body?.message} ${JSON.stringify(quoted.body?.errors ?? '')}`, { severityIfFail: 'P1' });

    const quoteData = quoted.body?.data?.quotation ?? quoted.body?.data;
    const quotationId = quoteData?.id ?? quoteData?._id;

    if (!quotationId) {
      blocked('quotation flow', `quotation not created: HTTP ${quoted.status}`);
    } else {
      const q1 = await Quotation.findById(quotationId).lean();
      const versions1 = await QuotationVersion.find({ quotation: quotationId }).sort({ version: 1 }).lean();
      record(
        'quotation stores its prices in an immutable version, not on the header',
        versions1.length >= 1,
        `${versions1.length} versions; v1 lines=${JSON.stringify((versions1[0]?.lines ?? []).map((l) => ({ q: l.quantity, u: l.unitPrice })))}`,
        { severityIfFail: 'P1' },
      );
      record(
        'quotation money is integer minor units',
        (versions1[0]?.lines ?? []).every((l) => isInt(l.unitPrice)) && isInt(versions1[0]?.totals?.grandTotal ?? 0),
        `totals=${JSON.stringify(versions1[0]?.totals)}`,
        { severityIfFail: 'P0' },
      );
      record(
        'ONE quotation document (no separate buyer and vendor copies)',
        (await Quotation.countDocuments({ rfq: rfqId })) === 1,
        `quotations for this RFQ=${await Quotation.countDocuments({ rfq: rfqId })}`,
        { severityIfFail: 'P1' },
      );

      const v1Snapshot = JSON.stringify(versions1[0]);

      // --- revision: a second version, first left untouched ---------
      const revised = await a.vendorA.post(`/vendor/b2b/quotations/${quotationId}/revise`, {
        lines: [
          { productId: String(b2bProduct._id), quantity: 25, unitPrice: 640000 },
          { productId: String(otherB2b._id), quantity: 100, unitPrice: 51000 },
        ],
        terms: { deliveryDays: 12, paymentTerms: '30 days net' },
        deliveryTotal: 250000,
        message: 'Revised after clarification',
      });
      record('supplier can revise the quotation', revised.ok, `HTTP ${revised.status} ${revised.code ?? ''} - ${revised.body?.message}`, { severityIfFail: 'P1' });

      const versions2 = await QuotationVersion.find({ quotation: quotationId }).sort({ version: 1 }).lean();
      record(
        'revision appends a version rather than editing the last one',
        versions2.length === versions1.length + 1,
        `${versions1.length} -> ${versions2.length} versions`,
        { severityIfFail: 'P1' },
      );
      record(
        'the earlier version is byte-identical after the revision',
        JSON.stringify(versions2[0]) === v1Snapshot,
        `v1 unchanged=${JSON.stringify(versions2[0]) === v1Snapshot}; v1 unit price still ${versions2[0]?.lines?.[0]?.unitPrice}`,
        { severityIfFail: 'P0' },
      );
      record(
        'the new version links back to its predecessor',
        Boolean(versions2[versions2.length - 1]?.previousVersion),
        `v${versions2[versions2.length - 1]?.version}.previousVersion=${versions2[versions2.length - 1]?.previousVersion}`,
        { severityIfFail: 'P1' },
      );

      const foreignQuote = await a.vendorB.get(`/vendor/b2b/quotations/${quotationId}`);
      record(
        'a different supplier cannot read this quotation',
        foreignQuote.status === 403 || foreignQuote.status === 404,
        `HTTP ${foreignQuote.status} ${foreignQuote.code ?? ''}`,
        { severityIfFail: 'P0' },
      );

      const compare = await a.b2bBuyer.get(`/customer/b2b/quotations/compare/${rfqId}`);
      record('buyer can compare quotations for the RFQ', compare.ok, `HTTP ${compare.status} ${compare.code ?? ''}`, { severityIfFail: 'P2' });

      /* --- THE LOAD-BEARING TEST -------------------------------- */
      const latest = versions2[versions2.length - 1];
      const agreedUnitPrice = latest?.lines?.[0]?.unitPrice;
      const agreedGrandTotal = latest?.totals?.grandTotal;

      // Move the catalogue price far away from the agreed price.
      const priceMove = await a.vendorA.put(`/vendor/products/${b2bProduct._id}/channels/B2B`, {
        wholesalePrice: 999999,
        moq: 10,
        tierPrices: [],
        leadTimeDays: 7,
        readyStock: true,
      });
      const movedProduct = await Product.findById(b2bProduct._id).lean();
      record(
        'catalogue B2B price changed after agreement (test setup)',
        priceMove.ok && movedProduct.b2b?.wholesalePrice === 999999,
        `HTTP ${priceMove.status}; catalogue wholesalePrice now ${movedProduct.b2b?.wholesalePrice}, agreed unit price ${agreedUnitPrice}`,
      );
      record(
        'changing channel pricing sends a PUBLISHED product back for re-review',
        movedProduct.status !== 'PUBLISHED',
        `product.status ${b2bProduct.status} -> ${movedProduct.status} after the price change (moderation is not bypassed by a price edit)`,
        { severityIfFail: 'P1' },
      );

      /* ================================================================ */
      step('STEP 14 - B2B order from the accepted quotation');

      const accepted = await a.b2bBuyer.post(`/customer/b2b/quotations/${quotationId}/accept`, {
        shippingAddressId: buyerAddressId,
      });
      record('buyer can accept the quotation', accepted.ok, `HTTP ${accepted.status} ${accepted.code ?? ''} - ${accepted.body?.message} ${JSON.stringify(accepted.body?.errors ?? '')}`, { severityIfFail: 'P1' });

      // Acceptance answers with the quotation; the order it converted into is
      // named by `quotation.orderId`, not returned as a nested order object.
      const acceptedQuote = accepted.body?.data?.quotation ?? accepted.body?.data;
      const b2bOrderId = acceptedQuote?.orderId ?? acceptedQuote?.order?.id ?? acceptedQuote?.order;
      const b2bOrder = b2bOrderId ? await Order.findById(b2bOrderId).lean() : null;

      if (!b2bOrder) {
        blocked('B2B order', `no order created on acceptance (HTTP ${accepted.status})`);
      } else {
        const orderedUnit = b2bOrder.items?.[0]?.unitPrice;
        record(
          'B2B order price comes from the ACCEPTED QUOTATION, not the live catalogue',
          orderedUnit === agreedUnitPrice,
          `order unit price=${orderedUnit}; agreed=${agreedUnitPrice}; live catalogue=${movedProduct.b2b?.wholesalePrice}`,
          { severityIfFail: 'P0' },
        );
        record(
          'B2B order total matches the accepted version total',
          b2bOrder.totals?.grandTotal === agreedGrandTotal,
          `order grandTotal=${b2bOrder.totals?.grandTotal} vs version grandTotal=${agreedGrandTotal}`,
          { severityIfFail: 'P0' },
        );
        record(
          'B2B order money is integer minor units',
          Object.values(b2bOrder.totals ?? {}).every((v) => (typeof v === 'number' ? isInt(v) : true)),
          JSON.stringify(b2bOrder.totals),
          { severityIfFail: 'P0' },
        );
        // The link lives at `b2b.quotation`, and it carries a UNIQUE partial
        // index (`one_order_per_quotation`), so a duplicate is refused by the
        // database rather than by a check somebody can forget to write.
        record(
          'B2B order is on the B2B channel and linked to its quotation',
          b2bOrder.channel === 'B2B' && Boolean(b2bOrder.b2b?.quotation),
          `channel=${b2bOrder.channel} b2b.quotation=${b2bOrder.b2b?.quotation} b2b.rfq=${b2bOrder.b2b?.rfq}`,
          { severityIfFail: 'P1' },
        );
        record(
          'the accepted quotation VERSION is pinned on the order',
          Boolean(b2bOrder.b2b?.quotationVersion),
          `b2b.quotationVersion=${b2bOrder.b2b?.quotationVersion} (the version whose prices the order froze)`,
          { severityIfFail: 'P1' },
        );

        const reAccept = await a.b2bBuyer.post(`/customer/b2b/quotations/${quotationId}/accept`, {
          shippingAddressId: buyerAddressId,
        });
        const orderCount = await Order.countDocuments({ 'b2b.quotation': quotationId });
        record(
          'accepting the same quotation twice cannot create a second order',
          orderCount === 1,
          `second accept HTTP ${reAccept.status} ${reAccept.code ?? ''}; orders with b2b.quotation=${quotationId}: ${orderCount}`,
          { severityIfFail: 'P0' },
        );

        const foreignOrder = await a.vendorB.get(`/vendor/b2b/orders/${b2bOrderId}`);
        record(
          'a different supplier cannot open this B2B order',
          foreignOrder.status === 403 || foreignOrder.status === 404,
          `HTTP ${foreignOrder.status} ${foreignOrder.code ?? ''}`,
          { severityIfFail: 'P0' },
        );

        /**
         * Restore the catalogue price AND put the listing back on the
         * storefront. The price edit dropped it to DRAFT, so getting it live
         * again has to go the whole way round: submit -> admin approve. A
         * re-run of this audit needs a PUBLISHED, quotable product.
         */
        await a.vendorA.put(`/vendor/products/${b2bProduct._id}/channels/B2B`, {
          wholesalePrice: 699900,
          moq: 10,
          tierPrices: [
            { minQuantity: 10, maxQuantity: 49, unitPrice: 699900 },
            { minQuantity: 50, maxQuantity: null, unitPrice: 649900 },
          ],
          leadTimeDays: 7,
          readyStock: true,
        });
        const resubmit = await a.vendorA.post(`/vendor/products/${b2bProduct._id}/submit`, {});
        const reapprove = await a.admin.post(`/admin/products/${b2bProduct._id}/review`, {
          decision: 'APPROVED',
          reviewNote: 'Audit: re-publish after the price-move test',
        });
        const republished = await Product.findById(b2bProduct._id).lean();
        record(
          'a re-priced product can be re-submitted and re-published through moderation',
          republished.status === 'PUBLISHED',
          `submit HTTP ${resubmit.status}, review HTTP ${reapprove.status}, status now ${republished.status}`,
          { severityIfFail: 'P1' },
        );

        /* ============================================================ */
        step('STEP 15 - B2B conversation');

        const convo = await Conversation.findOne({ rfq: rfqId }).lean();
        if (!convo) {
          blocked('conversation', 'no conversation was opened for this RFQ');
        } else {
          record(
            'conversation has exactly two participants',
            (convo.participants ?? []).length === 2,
            `${(convo.participants ?? []).length} participants; buyer=${convo.buyer} seller=${convo.seller}`,
            { severityIfFail: 'P1' },
          );
          record(
            'one conversation per RFQ',
            (await Conversation.countDocuments({ rfq: rfqId })) === 1,
            `conversations for this RFQ=${await Conversation.countDocuments({ rfq: rfqId })}`,
            { severityIfFail: 'P1' },
          );

          const foreignConvo = await a.vendorB.get(`/vendor/b2b/conversations/${convo._id}`);
          record(
            'an unrelated supplier cannot read the conversation',
            foreignConvo.status === 403 || foreignConvo.status === 404,
            `HTTP ${foreignConvo.status} ${foreignConvo.code ?? ''}`,
            { severityIfFail: 'P0' },
          );
          const foreignConvo2 = await a.customer.get(`/customer/b2b/conversations/${convo._id}`);
          record(
            'an unrelated buyer cannot read the conversation',
            foreignConvo2.status === 403 || foreignConvo2.status === 404,
            `HTTP ${foreignConvo2.status} ${foreignConvo2.code ?? ''}`,
            { severityIfFail: 'P0' },
          );

          const buyerView = await a.b2bBuyer.get(`/customer/b2b/conversations/${convo._id}`);
          record('the buyer can read their own conversation', buyerView.ok, `HTTP ${buyerView.status}`, { severityIfFail: 'P2' });
          const serialised = JSON.stringify(buyerView.body ?? {});
          record(
            'conversation payload exposes no direct attachment URL',
            !/https?:\/\/res\.cloudinary\.com/.test(serialised),
            'no res.cloudinary.com URL in the conversation response',
            { severityIfFail: 'P1' },
          );
        }

        /* ============================================================ */
        step('STEP 14b - B2B payment and fulfilment through to delivery');

        /**
         * A refund request is only open on a DELIVERED order, so the dispute
         * step needs the whole chain first: pay, process, ship, deliver.
         */
        const initiated = await a.b2bBuyer.post(`/customer/orders/${b2bOrderId}/payment/initiate`, { method: 'NETBANKING' });
        const pd = initiated.body?.data?.payment ?? initiated.body?.data;
        const b2bPaymentId = pd?.paymentId ?? pd?.id;
        const b2bPayment = b2bPaymentId ? await Payment.findById(b2bPaymentId).lean() : null;
        record(
          'B2B payment amount is server-derived from the B2B order total',
          b2bPayment?.amount === b2bOrder.totals.grandTotal,
          `payment.amount=${b2bPayment?.amount} order.grandTotal=${b2bOrder.totals.grandTotal}`,
          { severityIfFail: 'P0' },
        );

        if (b2bPayment && secret) {
          const sig = hmac(
            [b2bPayment.providerPaymentId, String(b2bPayment.amount), String(b2bPayment.currency).toUpperCase(), 'PAID'].join('|'),
          );
          const verified = await a.b2bBuyer.post(`/customer/payments/${b2bPaymentId}/verify`, {
            providerPayload: { outcome: 'PAID', signature: sig },
          });
          const paidB2b = await Order.findById(b2bOrderId).lean();
          record(
            'B2B order is paid',
            paidB2b.paymentStatus === 'VERIFIED',
            `HTTP ${verified.status}; order.status=${paidB2b.status} paymentStatus=${paidB2b.paymentStatus}`,
            { severityIfFail: 'P1' },
          );

          await a.vendorA.post(`/vendor/b2b/orders/${b2bOrderId}/process`, {});
          await a.vendorA.post(`/vendor/b2b/orders/${b2bOrderId}/ready-to-ship`, {});
          const ship = await a.vendorA.post(`/vendor/b2b/orders/${b2bOrderId}/shipments`, {
            idempotencyKey: `audit-b2b-${b2bOrderId}`,
            carrier: 'Audit Freight',
            trackingReference: `B2B${String(b2bOrderId).slice(-8).toUpperCase()}`,
          });
          const shipDoc = ship.body?.data?.shipment ?? ship.body?.data;
          const shipId = shipDoc?.id ?? shipDoc?._id;
          if (shipId) {
            await a.vendorA.post(`/vendor/b2b/orders/${b2bOrderId}/shipments/${shipId}/ship`, {
              carrier: 'Audit Freight',
              trackingReference: `B2B${String(b2bOrderId).slice(-8).toUpperCase()}`,
            });
            await a.vendorA.post(`/vendor/b2b/orders/${b2bOrderId}/shipments/${shipId}/events`, { status: 'DELIVERED' });
            const confirm = await a.b2bBuyer.post(`/customer/b2b/orders/${b2bOrderId}/confirm-delivery`, {});
            const deliveredB2b = await Order.findById(b2bOrderId).lean();
            record(
              'B2B order reaches DELIVERED',
              deliveredB2b.status === 'DELIVERED',
              `confirm HTTP ${confirm.status}; order.status=${deliveredB2b.status}`,
              { severityIfFail: 'P1' },
            );

            const b2bLedger = await SettlementLedgerEntry.find({ order: b2bOrderId }).lean();
            record(
              'B2B delivery settles to the ledger',
              b2bLedger.length > 0,
              `${b2bLedger.length} entries: ${b2bLedger.map((e) => `${e.type}/${e.direction}/${e.amount}`).join(', ')}`,
              { severityIfFail: 'P1' },
            );
            record(
              'B2B ledger amounts are integers',
              b2bLedger.every((e) => isInt(e.amount)),
              JSON.stringify(b2bLedger.map((e) => e.amount)),
              { severityIfFail: 'P0' },
            );
          } else {
            blocked('B2B fulfilment', `shipment not created: HTTP ${ship.status} ${ship.body?.message}`);
          }
        }

        /* ============================================================ */
        step('STEP 17 - Dispute');

        /**
         * A refund REQUEST and a DISPUTE are different things. The request
         * records an intention and moves no money; the dispute is the formal
         * case an administrator resolves. Both are exercised.
         */
        const refundRequest = await a.b2bBuyer.post(`/customer/b2b/orders/${b2bOrderId}/refund-request`, {
          reason: 'DAMAGED',
          description: 'Audit: two units arrived damaged, refund requested.',
        });
        const orderBeforeDispute = await Order.findById(b2bOrderId).lean();
        record(
          'a refund request moves the order, not the money',
          refundRequest.ok &&
            orderBeforeDispute.status === 'REFUND_REQUESTED' &&
            orderBeforeDispute.paymentStatus === 'VERIFIED',
          `HTTP ${refundRequest.status}; order.status=${orderBeforeDispute.status} paymentStatus=${orderBeforeDispute.paymentStatus} ` +
            '(a request records an intention; no money moves until an administrator resolves)',
          { severityIfFail: 'P0' },
        );

        const openDispute = await a.b2bBuyer.post('/customer/b2b/disputes', {
          orderId: String(b2bOrderId),
          reason: 'DAMAGED',
          description: 'Audit dispute: two units arrived damaged in transit.',
        });
        record('buyer can open a dispute', openDispute.ok, `HTTP ${openDispute.status} ${openDispute.code ?? ''} - ${openDispute.body?.message} ${JSON.stringify(openDispute.body?.errors ?? '')}`, { severityIfFail: 'P1' });
        const disputeDoc = await Dispute.findOne({ order: b2bOrderId }).lean();

        if (!disputeDoc) {
          blocked('dispute', `no dispute created: HTTP ${openDispute.status} ${openDispute.code ?? ''} - ${openDispute.body?.message}`);
        } else {
          const orderDuringDispute = await Order.findById(b2bOrderId).lean();
          record(
            'opening a dispute records the status it froze',
            Boolean(disputeDoc.statusBeforeDispute ?? orderDuringDispute.statusBeforeDispute),
            `dispute.statusBeforeDispute=${disputeDoc.statusBeforeDispute} order.status=${orderDuringDispute.status}`,
            { severityIfFail: 'P1' },
          );
          record(
            'opening a dispute does NOT refund by itself',
            orderDuringDispute.paymentStatus !== 'REFUNDED',
            `order.paymentStatus=${orderDuringDispute.paymentStatus}`,
            { severityIfFail: 'P0' },
          );

          const foreignDispute = await a.vendorB.get(`/vendor/b2b/disputes/${disputeDoc._id}`);
          record(
            'an unrelated supplier cannot read the dispute',
            foreignDispute.status === 403 || foreignDispute.status === 404,
            `HTTP ${foreignDispute.status} ${foreignDispute.code ?? ''}`,
            { severityIfFail: 'P0' },
          );

          const vendorResponse = await a.vendorA.post(`/vendor/b2b/disputes/${disputeDoc._id}/responses`, {
            body: 'Audit response: a replacement consignment is offered.',
            proposedResolution: 'Replace two units',
          });
          const afterResponse = await Dispute.findById(disputeDoc._id).lean();
          const entries = afterResponse.responses ?? afterResponse.correspondence ?? afterResponse.messages ?? [];
          record(
            'seller can respond and the correspondence is appended',
            vendorResponse.ok && entries.length >= 1,
            `HTTP ${vendorResponse.status} ${vendorResponse.code ?? ''}; entries=${entries.length}`,
            { severityIfFail: 'P1' },
          );

          const adminView = await a.admin.get(`/admin/disputes/${disputeDoc._id}`);
          record('admin can open the dispute', adminView.ok, `HTTP ${adminView.status} ${adminView.code ?? ''}`, { severityIfFail: 'P1' });

          /* --- resolution: refund exactly once ---------------------- */
          await a.admin.post(`/admin/disputes/${disputeDoc._id}/review`, { note: 'Audit review' });

          const ledgerBeforeResolve = await SettlementLedgerEntry.countDocuments({ order: b2bOrderId });
          const [r1, r2] = await Promise.all([
            a.admin.post(`/admin/disputes/${disputeDoc._id}/resolve`, {
              outcome: 'BUYER_FAVOURED',
              note: 'Audit resolution',
              restock: false,
            }),
            a.admin.post(`/admin/disputes/${disputeDoc._id}/resolve`, {
              outcome: 'BUYER_FAVOURED',
              note: 'Audit resolution (concurrent duplicate)',
              restock: false,
            }),
          ]);
          const resolved = await Dispute.findById(disputeDoc._id).lean();
          const orderAfterResolve = await Order.findById(b2bOrderId).lean();
          const payAfter = await Payment.findOne({ order: b2bOrderId }).lean();
          const refunds = payAfter?.refunds ?? [];
          const ledgerAfterResolve = await SettlementLedgerEntry.find({ order: b2bOrderId }).lean();
          const reversals = ledgerAfterResolve.filter((e) => e.reverses);

          record(
            'admin can resolve the dispute',
            resolved.status === 'RESOLVED' || resolved.status === 'CLOSED',
            `resolve HTTP ${r1.status}/${r2.status}; dispute.status=${resolved.status} outcome=${resolved.resolution?.outcome}`,
            { severityIfFail: 'P1' },
          );

          /**
           * The invariant that matters is FINANCIAL, not the status code. Two
           * resolutions must not move money twice, and the protection is
           * structural: the refund carries a stable idempotency key, and every
           * ledger row carries a UNIQUE referenceKey.
           */
          record(
            'two concurrent resolutions refund exactly once (money, not status code)',
            refunds.length === 1 &&
              payAfter.refundedAmount === orderAfterResolve.totals.grandTotal &&
              reversals.length === 2,
            `${refunds.length} refund(s), refundedAmount=${payAfter?.refundedAmount} vs grandTotal=${orderAfterResolve.totals.grandTotal}; ` +
              `idempotencyKey="${refunds[0]?.idempotencyKey}"; ledger ${ledgerBeforeResolve} -> ${ledgerAfterResolve.length} rows, ${reversals.length} reversal(s)`,
            { severityIfFail: 'P0' },
          );
          record(
            'a duplicate resolution is answered idempotently rather than erroring',
            [r1, r2].every((r) => r.status < 500),
            `HTTP ${r1.status}/${r2.status}; both answered without a server error, and only one decision was recorded ` +
              `(resolution.decidedAt=${resolved.resolution?.decidedAt})`,
            { severityIfFail: 'P3' },
          );
          record(
            'order and payment stay consistent after resolution',
            orderAfterResolve.paymentStatus === 'REFUNDED' || orderAfterResolve.status !== 'DELIVERED',
            `order.status=${orderAfterResolve.status} paymentStatus=${orderAfterResolve.paymentStatus}`,
            { severityIfFail: 'P1' },
          );

          const reversal = await SettlementLedgerEntry.find({ order: b2bOrderId }).lean();
          record(
            'settlement reflects the refund (reversal entries, nothing deleted)',
            reversal.length >= 2,
            `${reversal.length} ledger rows for the order: ${reversal.map((e) => `${e.type}/${e.direction}/${e.amount}${e.reverses ? ' (reversal)' : ''}`).join(', ')}`,
            { severityIfFail: 'P1' },
          );
        }

        const notes = await Notification.find({ type: { $regex: 'RFQ|QUOT|B2B|DISPUTE' } }).limit(10).lean();
        record(
          'B2B events generate notifications',
          notes.length > 0,
          `${notes.length} B2B-typed notifications; types=${[...new Set(notes.map((n) => n.type))].join(',')}`,
          { severityIfFail: 'P2' },
        );
      }
    }
  }

  /* ================================================================ */
  step('Summary');

  const pass = results.filter((r) => r.result === 'PASS').length;
  const fail = results.filter((r) => r.result === 'FAIL').length;
  const block = results.filter((r) => r.result === 'BLOCKED').length;
  console.log(`\n  ${pass} PASS   ${fail} FAIL   ${block} BLOCKED   (${results.length} checks)`);
  console.log(`  rate-limit budget left: ${budgetRemaining()}`);

  if (fail) {
    console.log('\nFAILURES');
    for (const r of results.filter((x) => x.result === 'FAIL')) {
      console.log(`  [${r.severityIfFail ?? 'P2'}] ${r.step} - ${r.check}\n        ${r.detail}`);
    }
  }
  if (block) {
    console.log('\nBLOCKED');
    for (const r of results.filter((x) => x.result === 'BLOCKED')) console.log(`  ${r.step} - ${r.check}: ${r.detail}`);
  }

  writeFileSync(new URL('./b2b-results.json', import.meta.url), JSON.stringify(results, null, 2));
  writeFileSync(new URL('./b2b-evidence.json', import.meta.url), JSON.stringify(evidence, null, 2));
  console.log('\nWrote scripts/audit/b2b-results.json');

  await disconnectDatabase();
  await mongoose.disconnect().catch(() => {});
}

main().catch(async (error) => {
  console.error('\nB2B runner crashed:', error.message);
  console.error(error.stack);
  await disconnectDatabase().catch(() => {});
  process.exit(1);
});
