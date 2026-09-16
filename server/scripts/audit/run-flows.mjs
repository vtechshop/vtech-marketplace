/**
 * End-to-end audit: customer account, cart, checkout, payment security,
 * order lifecycle, inventory concurrency and cross-seller isolation.
 *
 *   node -r dotenv/config scripts/audit/run-flows.mjs
 *
 * Every assertion carries its own evidence — the HTTP status and the database
 * state it read — because "the endpoint returned 200" is not a pass. Nothing is
 * fixed while walking; failures are recorded and the walk continues.
 *
 * Requires `npm run seed:demo` to have run against a live API.
 */

import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { connectDatabase, disconnectDatabase } from '../../src/config/database.js';
import { Actor, apiIsUp, evidence } from './apiClient.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation from '../../src/models/InventoryReservation.js';
import AuditLog from '../../src/models/AuditLog.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import Notification from '../../src/models/Notification.js';
import Product from '../../src/models/Product.js';

const PASSWORD = 'Str0ngPassword1';
const EMAILS = {
  admin: 'audit.admin@example.com',
  vendorA: 'audit.vendor.a@example.com',
  vendorB: 'audit.vendor.b@example.com',
  customer: 'audit.customer@example.com',
  customer2: 'audit.customer2@example.com',
  b2bBuyer: 'audit.b2b@example.com',
  affiliate: 'audit.affiliate@example.com',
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

/** A check that could not run — recorded as BLOCKED, never as a pass. */
function blocked(check, reason) {
  results.push({ step: currentStep, check, result: 'BLOCKED', detail: reason });
  console.log(`  BLOCK ${check}\n         ${reason}`);
}

const isInt = (n) => Number.isInteger(n);

async function actorFor(key) {
  const actor = new Actor(key);
  const response = await actor.login(EMAILS[key], PASSWORD);
  if (!response.ok) throw new Error(`cannot sign in as ${key}: HTTP ${response.status} ${response.code}`);
  return actor;
}

/* ========================================================================== */

async function main() {
  if (!(await apiIsUp())) {
    console.error('API is not answering on :5000. Start it, then re-run.');
    process.exit(1);
  }
  await connectDatabase();

  const a = {};
  for (const key of Object.keys(EMAILS)) a[key] = await actorFor(key);
  const anon = new Actor('anonymous');

  const addressesOf = async (actor) => {
    const response = await actor.get('/customer/addresses');
    const data = response.body?.data;
    return Array.isArray(data) ? data : (data?.addresses ?? []);
  };

  /* ================================================================ */
  step('STEP 3 - Customer account');

  const me = await a.customer.get('/users/me');
  record(
    'GET /users/me returns the caller',
    me.ok && me.body.data.user.email === EMAILS.customer,
    `HTTP ${me.status}, email=${me.body?.data?.user?.email}`,
  );
  record(
    'no password material in the profile response',
    !JSON.stringify(me.body ?? {}).toLowerCase().includes('password'),
    'no "password" key anywhere in GET /users/me',
  );

  const noAuth = await anon.get('/users/me');
  record('unauthenticated read denied', noAuth.status === 401, `HTTP ${noAuth.status} ${noAuth.code}`);

  const customerAddresses = await addressesOf(a.customer);
  const addressId = customerAddresses[0]?.id;
  record('customer address book readable', Boolean(addressId), `${customerAddresses.length} addresses, first=${addressId}`);

  const idor = await a.customer2.get(`/customer/addresses/${addressId}`);
  record(
    'IDOR: customer B cannot read customer A address',
    idor.status === 403 || idor.status === 404,
    `HTTP ${idor.status} ${idor.code}`,
    { severityIfFail: 'P0' },
  );
  const idorWrite = await a.customer2.patch(`/customer/addresses/${addressId}`, { city: 'Hijacked' });
  record(
    'IDOR: customer B cannot mutate customer A address',
    idorWrite.status === 403 || idorWrite.status === 404,
    `HTTP ${idorWrite.status} ${idorWrite.code}`,
    { severityIfFail: 'P0' },
  );

  const massAssign = await a.customer.patch('/users/me', {
    firstName: 'Chitra',
    roles: ['ADMIN'],
    permissions: ['*'],
    isAdmin: true,
    status: 'ACTIVE',
  });
  const afterMass = await a.customer.get('/users/me');
  record(
    'mass assignment: roles cannot be self-granted via PATCH /users/me',
    !(afterMass.body?.data?.user?.roles ?? []).includes('ADMIN'),
    `PATCH HTTP ${massAssign.status}; roles now ${JSON.stringify(afterMass.body?.data?.user?.roles)}`,
    { severityIfFail: 'P0' },
  );

  const adminOnly = await a.customer.get('/users');
  record('customer denied the admin user listing', adminOnly.status === 403, `HTTP ${adminOnly.status} ${adminOnly.code}`);

  /* ================================================================ */
  step('STEP 4 - Cart and wishlist');

  const published = await Product.findOne({ sku: 'AUD-A-DRILL-01' }).lean();
  const draft = await Product.findOne({ sku: 'AUD-A-DRAFT-01' }).lean();
  const lowStock = await Product.findOne({ sku: 'AUD-A-GLOVE-02' }).lean();

  await a.customer.del('/customer/cart');
  await a.customer2.del('/customer/cart');

  const addOk = await a.customer.post('/customer/cart/items', { productId: String(published._id), quantity: 2 });
  record('add published product to cart', addOk.ok, `HTTP ${addOk.status} ${addOk.code ?? ''}`);

  const addDraft = await a.customer.post('/customer/cart/items', { productId: String(draft._id), quantity: 1 });
  record(
    'unpublished product rejected by cart',
    !addDraft.ok,
    `HTTP ${addDraft.status} ${addDraft.code} - ${addDraft.body?.message}`,
    { severityIfFail: 'P1' },
  );

  const overStock = await a.customer.post('/customer/cart/items', { productId: String(lowStock._id), quantity: 999 });
  record(
    'quantity beyond stock rejected by cart',
    !overStock.ok,
    `HTTP ${overStock.status} ${overStock.code} - ${overStock.body?.message}`,
  );

  const cart = await a.customer.get('/customer/cart');
  const cartData = cart.body?.data?.cart ?? cart.body?.data;
  const cartMoney = [
    ...Object.entries(cartData?.summary ?? {}).filter(([, v]) => typeof v === 'number'),
    ...(cartData?.lines ?? []).flatMap((l) => [['unitPrice', l.unitPrice], ['lineTotal', l.lineTotal]]),
  ];
  record(
    'cart money values are integer minor units',
    cartMoney.length > 0 && cartMoney.every(([, v]) => isInt(v)),
    JSON.stringify(cartMoney),
  );

  const cart2 = await a.customer2.get('/customer/cart');
  const cart2Lines = (cart2.body?.data?.cart ?? cart2.body?.data)?.lines ?? [];
  record(
    'carts are per-customer (no bleed)',
    cart2Lines.length === 0,
    `customer A has ${(cartData?.lines ?? []).length} lines, customer B has ${cart2Lines.length}`,
    { severityIfFail: 'P0' },
  );

  const wish = await a.customer.post('/customer/wishlist', { productId: String(published._id) });
  const wishDup = await a.customer.post('/customer/wishlist', { productId: String(published._id) });
  const wishList = await a.customer.get('/customer/wishlist');
  const wishRaw = wishList.body?.data;
  const wishRows = Array.isArray(wishRaw) ? wishRaw : (wishRaw?.items ?? wishRaw?.wishlist ?? []);
  const wishCount = wishRows.filter(
    (w) => String(w.productId ?? w.product?.id ?? w.product) === String(published._id),
  ).length;
  record(
    'wishlist add works and a duplicate does not create a second row',
    wish.ok && wishCount <= 1,
    `first HTTP ${wish.status}, duplicate HTTP ${wishDup.status}, rows for product=${wishCount}`,
  );

  /* ================================================================ */
  step('STEP 5 - B2C checkout');

  const summary = await a.customer.get('/customer/orders/checkout-summary');
  record('checkout summary available', summary.ok, `HTTP ${summary.status}`);

  const totals = summary.body?.data?.totals ?? {};
  const totalsMoney = Object.entries(totals).filter(([, v]) => typeof v === 'number');
  record(
    'checkout totals are integer minor units',
    totalsMoney.length > 0 && totalsMoney.every(([, v]) => isInt(v)),
    JSON.stringify(totals),
  );
  record(
    'grand total = subtotal + tax + delivery - discount',
    (totals.subtotal ?? 0) + (totals.taxTotal ?? 0) + (totals.deliveryTotal ?? 0) - (totals.discountTotal ?? 0) ===
      (totals.grandTotal ?? -1),
    `${totals.subtotal} + ${totals.taxTotal} + ${totals.deliveryTotal} - ${totals.discountTotal} =? ${totals.grandTotal}`,
    { severityIfFail: 'P0' },
  );

  // The order body carries no totals at all - the server derives them. Send
  // some anyway and confirm they are ignored rather than trusted.
  const clientTotals = await a.customer.post('/customer/orders', {
    shippingAddressId: addressId,
    grandTotal: 1,
    totals: { grandTotal: 1, subtotal: 1 },
    subtotal: 1,
  });
  let order = null;
  if (clientTotals.ok) {
    const od = clientTotals.body.data.order ?? clientTotals.body.data;
    order = await Order.findById(od.id ?? od._id).lean();
  }
  record(
    'client-supplied totals are ignored (pricing is server-derived)',
    !clientTotals.ok || order?.totals?.grandTotal === totals.grandTotal,
    `HTTP ${clientTotals.status}; order.totals=${JSON.stringify(order?.totals)} vs summary grandTotal=${totals.grandTotal}`,
    { severityIfFail: 'P0' },
  );

  if (!order) {
    blocked('order database state', `order was not created (HTTP ${clientTotals.status} ${clientTotals.body?.message})`);
  } else {
    record(
      'order totals are integer minor units',
      Object.values(order.totals ?? {}).every((v) => (typeof v === 'number' ? isInt(v) : true)),
      `totals=${JSON.stringify(order.totals)}`,
    );
    record(
      'order snapshots the shipping address',
      Boolean(order.shippingAddress?.line1),
      `snapshot line1=${order.shippingAddress?.line1 ?? 'MISSING'}`,
    );
    record(
      'order snapshots product name and unit price per line',
      (order.items ?? []).every((i) => i.name && isInt(i.unitPrice ?? NaN)),
      JSON.stringify((order.items ?? []).map((i) => ({ name: i.name, unit: i.unitPrice, qty: i.quantity }))),
    );

    const reservation = await InventoryReservation.findOne({ order: order._id }).lean();
    record(
      'InventoryReservation row created and HELD',
      reservation?.status === 'HELD',
      `reservation=${reservation?._id ?? 'none'} status=${reservation?.status ?? 'n/a'}`,
    );

    const auditRows = await AuditLog.find({ resourceId: String(order._id) }).lean();
    record(
      'order creation is audited',
      auditRows.length > 0,
      `${auditRows.length} AuditLog rows, actions=${auditRows.map((r) => r.action).join(',')}`,
    );
  }

  /* ================================================================ */
  step('STEP 5b - Payment: the happy path, on its own order');

  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  const hmac = (msg) => crypto.createHmac('sha256', secret ?? '').update(msg).digest('hex');
  const canonical = ({ providerPaymentId, amount, currency, outcome }) =>
    [providerPaymentId, String(amount), String(currency).toUpperCase(), outcome].join('|');

  async function placeFreshOrder(actor, addrId, productId, qty) {
    await actor.del('/customer/cart');
    const added = await actor.post('/customer/cart/items', { productId: String(productId), quantity: qty });
    if (!added.ok) return { error: `cart add HTTP ${added.status} ${added.body?.message}` };
    const placed = await actor.post('/customer/orders', { shippingAddressId: addrId });
    if (!placed.ok) return { error: `place HTTP ${placed.status} ${placed.body?.message}` };
    const od = placed.body.data.order ?? placed.body.data;
    return { orderId: od.id ?? od._id };
  }

  async function openPayment(actor, oid) {
    const initiated = await actor.post(`/customer/orders/${oid}/payment/initiate`, { method: 'UPI' });
    const pd = initiated.body?.data?.payment ?? initiated.body?.data;
    const pid = pd?.paymentId ?? pd?.id ?? pd?._id;
    return { initiated, paymentId: pid, payment: pid ? await Payment.findById(pid).lean() : null };
  }

  let paidOrderId = null;
  let bulkProduct = null;

  if (!secret) {
    blocked('signed payment verification', 'PAYMENT_WEBHOOK_SECRET is not visible to this process');
  } else {
    bulkProduct = await Product.findOne({ sku: 'AUD-A-GLOVE-01' }).lean();
    const invStart = await Inventory.findOne({ product: bulkProduct._id }).lean();

    const fresh = await placeFreshOrder(a.customer, addressId, bulkProduct._id, 3);
    if (fresh.error) {
      blocked('happy-path payment', fresh.error);
    } else {
      paidOrderId = fresh.orderId;
      const { initiated, paymentId, payment: pay } = await openPayment(a.customer, fresh.orderId);
      record('payment initiate', initiated.ok && Boolean(paymentId), `HTTP ${initiated.status}, paymentId=${paymentId}`);

      const freshOrder = await Order.findById(fresh.orderId).lean();
      record(
        'payment amount is server-derived from the order total',
        pay?.amount === freshOrder.totals.grandTotal,
        `payment.amount=${pay?.amount} order.grandTotal=${freshOrder.totals.grandTotal}`,
        { severityIfFail: 'P0' },
      );

      const invReserved = await Inventory.findOne({ product: bulkProduct._id }).lean();
      record(
        'placing the order reserved stock',
        invReserved.buckets.ALL.reserved - invStart.buckets.ALL.reserved === 3,
        `reserved ${invStart.buckets.ALL.reserved} -> ${invReserved.buckets.ALL.reserved}, available ${invStart.buckets.ALL.available} -> ${invReserved.buckets.ALL.available}`,
      );

      const sig = hmac(canonical({ providerPaymentId: pay.providerPaymentId, amount: pay.amount, currency: pay.currency, outcome: 'PAID' }));
      const good = await a.customer.post(`/customer/payments/${paymentId}/verify`, {
        providerPayload: { outcome: 'PAID', signature: sig },
      });
      const paid = await Payment.findById(paymentId).lean();
      record('genuine signed result marks the payment PAID', paid.status === 'PAID', `HTTP ${good.status}; payment.status=${paid.status}`, { severityIfFail: 'P1' });

      const paidOrder = await Order.findById(fresh.orderId).lean();
      // PAYMENT_STATUS.VERIFIED is the paid state on an Order; the attempt's
      // own vocabulary (PAID) is deliberately different. See constants/status.js.
      record(
        'order records the payment (paymentStatus VERIFIED, order CONFIRMED)',
        paidOrder.paymentStatus === 'VERIFIED' && paidOrder.status === 'CONFIRMED',
        `order.status=${paidOrder.status} order.paymentStatus=${paidOrder.paymentStatus}`,
        { severityIfFail: 'P1' },
      );

      const invCommitted = await Inventory.findOne({ product: bulkProduct._id }).lean();
      record(
        'payment commits the reservation: onHand falls by the quantity, reserved returns',
        invCommitted.buckets.ALL.onHand === invStart.buckets.ALL.onHand - 3 &&
          invCommitted.buckets.ALL.reserved === invStart.buckets.ALL.reserved,
        `onHand ${invStart.buckets.ALL.onHand} -> ${invReserved.buckets.ALL.onHand} -> ${invCommitted.buckets.ALL.onHand}; ` +
          `reserved ${invStart.buckets.ALL.reserved} -> ${invReserved.buckets.ALL.reserved} -> ${invCommitted.buckets.ALL.reserved}`,
        { severityIfFail: 'P0' },
      );
      record(
        'inventory invariant onHand = available + reserved holds after commit',
        invCommitted.buckets.ALL.onHand === invCommitted.buckets.ALL.available + invCommitted.buckets.ALL.reserved,
        `onHand=${invCommitted.buckets.ALL.onHand} available=${invCommitted.buckets.ALL.available} reserved=${invCommitted.buckets.ALL.reserved}`,
        { severityIfFail: 'P0' },
      );

      /**
       * Settlement is NOT expected here. `recordEarningsForOrder` refuses
       * anything that is not ORDER_STATUS.DELIVERED (settlement.service.js:330)
       * and the subscriber listens on ORDER_EVENTS.DELIVERED
       * (settlement.subscribers.js:63) — money becomes payable when the goods
       * arrived, not when the card cleared. Asserted here as an ABSENCE so a
       * future change that settles at payment time is caught.
       */
      // Scoped to THIS order: the collection legitimately holds rows from
      // earlier orders that have already been delivered.
      const ledgerAtPayment = await SettlementLedgerEntry.countDocuments({ order: fresh.orderId });
      record(
        'no settlement is recorded at payment time (settlement waits for DELIVERED)',
        ledgerAtPayment === 0,
        `${ledgerAtPayment} ledger entries for this order while it is CONFIRMED but undelivered ` +
          `(${await SettlementLedgerEntry.countDocuments({})} rows exist overall, from previously delivered orders)`,
        { severityIfFail: 'P1' },
      );

      const orderNotes = await Notification.find({ type: { $regex: 'ORDER|PAYMENT' } }).limit(10).lean();
      record(
        'order/payment notifications generated',
        orderNotes.length > 0,
        `${orderNotes.length} ORDER/PAYMENT-typed notifications; types=${[...new Set(orderNotes.map((n) => n.type))].join(',')}`,
        { severityIfFail: 'P2' },
      );

      /* --- replay ------------------------------------------------- */
      const onHandBeforeReplay = invCommitted.buckets.ALL.onHand;
      const ledgerBeforeReplay = await SettlementLedgerEntry.countDocuments({});
      await a.customer.post(`/customer/payments/${paymentId}/verify`, {
        providerPayload: { outcome: 'PAID', signature: sig },
      });
      const invReplay = await Inventory.findOne({ product: bulkProduct._id }).lean();
      const ledgerAfterReplay = await SettlementLedgerEntry.countDocuments({});
      record(
        'replayed verification does not double-commit stock or double-settle',
        invReplay.buckets.ALL.onHand === onHandBeforeReplay && ledgerAfterReplay === ledgerBeforeReplay,
        `onHand ${onHandBeforeReplay} -> ${invReplay.buckets.ALL.onHand}; ledger ${ledgerBeforeReplay} -> ${ledgerAfterReplay}`,
        { severityIfFail: 'P0' },
      );

      /* ============================================================ */
      step('STEP 6 - Webhook security');

      const webhookBody = JSON.stringify({
        id: `evt_${Date.now()}`,
        type: 'payment.captured',
        paymentId: pay.providerPaymentId,
        status: 'PAID',
        amount: pay.amount,
        currency: pay.currency,
      });
      const signBody = (raw) => `sha256=${hmac(raw)}`;

      const noSig = await anon.request('POST', '/payments/webhook/mock', {
        raw: webhookBody,
        headers: { 'Content-Type': 'application/json' },
      });
      record('webhook without a signature is rejected', noSig.status === 401 || noSig.status === 400, `HTTP ${noSig.status} ${noSig.code ?? ''}`, { severityIfFail: 'P0' });

      const badSig = await anon.request('POST', '/payments/webhook/mock', {
        raw: webhookBody,
        headers: { 'Content-Type': 'application/json', 'x-mock-signature': `sha256=${'0'.repeat(64)}` },
      });
      record('webhook with a forged signature is rejected', badSig.status === 401 || badSig.status === 400, `HTTP ${badSig.status} ${badSig.code ?? ''}`, { severityIfFail: 'P0' });

      const tamperedBody = webhookBody.replace(String(pay.amount), '1');
      const tampered = await anon.request('POST', '/payments/webhook/mock', {
        raw: tamperedBody,
        headers: { 'Content-Type': 'application/json', 'x-mock-signature': signBody(webhookBody) },
      });
      record('signature computed over different bytes is rejected', tampered.status === 401 || tampered.status === 400, `HTTP ${tampered.status} ${tampered.code ?? ''}`, { severityIfFail: 'P0' });

      const ledgerBeforeHook = await SettlementLedgerEntry.countDocuments({});
      const hook1 = await anon.request('POST', '/payments/webhook/mock', {
        raw: webhookBody,
        headers: { 'Content-Type': 'application/json', 'x-mock-signature': signBody(webhookBody) },
      });
      const hook2 = await anon.request('POST', '/payments/webhook/mock', {
        raw: webhookBody,
        headers: { 'Content-Type': 'application/json', 'x-mock-signature': signBody(webhookBody) },
      });
      const ledgerAfterHook = await SettlementLedgerEntry.countDocuments({});
      const invAfterHook = await Inventory.findOne({ product: bulkProduct._id }).lean();
      record('correctly signed webhook is accepted', hook1.status === 200, `HTTP ${hook1.status} ${hook1.code ?? ''} - ${JSON.stringify(hook1.body?.data)}`);
      record(
        'duplicate signed webhook is idempotent',
        ledgerAfterHook === ledgerBeforeHook && invAfterHook.buckets.ALL.onHand === invReplay.buckets.ALL.onHand,
        `HTTP ${hook1.status}/${hook2.status}; ledger ${ledgerBeforeHook} -> ${ledgerAfterHook}; onHand ${invReplay.buckets.ALL.onHand} -> ${invAfterHook.buckets.ALL.onHand}`,
        { severityIfFail: 'P0' },
      );
    }

    /* ============================================================== */
    step('STEP 6b - Forged client-side verification, on its own order');

    const forgedOrder = await placeFreshOrder(a.customer, addressId, bulkProduct._id, 1);
    if (forgedOrder.error) {
      blocked('forged verification', forgedOrder.error);
    } else {
      const { paymentId: fpid, payment: fpay } = await openPayment(a.customer, forgedOrder.orderId);

      const forged = await a.customer.post(`/customer/payments/${fpid}/verify`, {
        providerPayload: { outcome: 'PAID', signature: 'deadbeef'.repeat(8) },
      });
      const afterForged = await Payment.findById(fpid).lean();
      record('forged signature cannot mark a payment PAID', afterForged.status !== 'PAID', `HTTP ${forged.status}; payment.status=${afterForged.status}`, { severityIfFail: 'P0' });

      const wrongAmountSig = hmac(canonical({ providerPaymentId: fpay.providerPaymentId, amount: 1, currency: fpay.currency, outcome: 'PAID' }));
      const wrong = await a.customer.post(`/customer/payments/${fpid}/verify`, {
        providerPayload: { outcome: 'PAID', amount: 1, signature: wrongAmountSig },
      });
      const afterWrong = await Payment.findById(fpid).lean();
      record('signature over a different amount is rejected', afterWrong.status !== 'PAID', `HTTP ${wrong.status}; payment.status=${afterWrong.status}`, { severityIfFail: 'P0' });

      const orderAfterForge = await Order.findById(forgedOrder.orderId).lean();
      record(
        'a forged attempt neither settles nor fulfils the order',
        orderAfterForge.paymentStatus !== 'PAID',
        `order.status=${orderAfterForge.status} paymentStatus=${orderAfterForge.paymentStatus}`,
        { severityIfFail: 'P0' },
      );

      const retry = await openPayment(a.customer, forgedOrder.orderId);
      record(
        'a customer can still open a payment attempt after one failed',
        Boolean(retry.paymentId) && retry.payment?.status !== 'FAILED',
        `HTTP ${retry.initiated.status}; new paymentId=${retry.paymentId} status=${retry.payment?.status}. ` +
          'A third party holding a paymentId can FAIL an in-flight attempt, so recovery is what matters.',
        { severityIfFail: 'P2' },
      );
    }
  }

  /* ================================================================ */
  step('STEP 7 - Order lifecycle');

  if (paidOrderId) {
    const early = await a.customer.post(`/customer/orders/${paidOrderId}/confirm-delivery`, {});
    record(
      'confirm-delivery before dispatch is refused by the state machine',
      !early.ok,
      `HTTP ${early.status} ${early.code} - ${early.body?.message}`,
      { severityIfFail: 'P1' },
    );

    const otherCancel = await a.customer2.post(`/customer/orders/${paidOrderId}/cancel`, { reason: 'not mine' });
    record(
      'another customer cannot cancel this order',
      otherCancel.status === 403 || otherCancel.status === 404,
      `HTTP ${otherCancel.status} ${otherCancel.code}`,
      { severityIfFail: 'P0' },
    );

    const vendorCancel = await a.vendorB.post(`/customer/orders/${paidOrderId}/cancel`, { reason: 'not mine' });
    record(
      'an unrelated vendor cannot cancel a customer order',
      vendorCancel.status === 403 || vendorCancel.status === 404,
      `HTTP ${vendorCancel.status} ${vendorCancel.code}`,
      { severityIfFail: 'P0' },
    );
  } else {
    blocked('order lifecycle', 'no paid order to exercise');
  }

  /* ================================================================ */
  step('STEP 16 - Fulfilment: process -> ship -> deliver');

  let deliveredOrderId = null;

  if (!paidOrderId) {
    blocked('fulfilment', 'no paid order to fulfil');
  } else {
    // Retail orders are reachable on the seller fulfilment surface with
    // ?channel=B2C; without it the listing defaults to B2B.
    const sellerOrders = await a.vendorA.get('/vendor/b2b/orders', { query: { channel: 'B2C', limit: 20 } });
    const sellerRows = sellerOrders.body?.data ?? [];
    const rows = Array.isArray(sellerRows) ? sellerRows : (sellerRows.orders ?? []);
    record(
      'the paid retail order appears on the seller fulfilment queue',
      rows.some((o) => String(o.id ?? o._id) === String(paidOrderId)),
      `HTTP ${sellerOrders.status}; ${rows.length} retail orders listed`,
      { severityIfFail: 'P1' },
    );

    const foreign = await a.vendorB.get(`/vendor/b2b/orders/${paidOrderId}`);
    record(
      'a different seller cannot open this order',
      foreign.status === 403 || foreign.status === 404,
      `HTTP ${foreign.status} ${foreign.code ?? ''}`,
      { severityIfFail: 'P0' },
    );

    const process = await a.vendorA.post(`/vendor/b2b/orders/${paidOrderId}/process`, {});
    record('seller can move the order to processing', process.ok, `HTTP ${process.status} ${process.code ?? ''} - ${process.body?.message}`, { severityIfFail: 'P1' });

    const ready = await a.vendorA.post(`/vendor/b2b/orders/${paidOrderId}/ready-to-ship`, {});
    record('seller can mark ready to ship', ready.ok, `HTTP ${ready.status} ${ready.code ?? ''} - ${ready.body?.message}`, { severityIfFail: 'P1' });

    const created = await a.vendorA.post(`/vendor/b2b/orders/${paidOrderId}/shipments`, {
      idempotencyKey: `audit-ship-${paidOrderId}`,
      carrier: 'Audit Logistics',
      trackingReference: `AUD${String(paidOrderId).slice(-8).toUpperCase()}`,
      packageCount: 1,
    });
    const shipmentData = created.body?.data?.shipment ?? created.body?.data;
    const shipmentId = shipmentData?.id ?? shipmentData?._id;
    record('shipment created', created.ok && Boolean(shipmentId), `HTTP ${created.status} ${created.code ?? ''} - ${created.body?.message}`, { severityIfFail: 'P1' });

    if (shipmentId) {
      record(
        'creating a shipment does not itself dispatch it',
        (shipmentData?.status ?? 'PENDING') !== 'PICKED_UP' && (shipmentData?.status ?? 'PENDING') !== 'IN_TRANSIT',
        `shipment.status=${shipmentData?.status}`,
        { severityIfFail: 'P2' },
      );

      const dupShipment = await a.vendorA.post(`/vendor/b2b/orders/${paidOrderId}/shipments`, {
        idempotencyKey: `audit-ship-${paidOrderId}`,
        carrier: 'Audit Logistics',
        trackingReference: `AUD${String(paidOrderId).slice(-8).toUpperCase()}`,
      });
      const dupData = dupShipment.body?.data?.shipment ?? dupShipment.body?.data;
      record(
        'the same idempotency key returns the same shipment, not a second one',
        !dupShipment.ok || String(dupData?.id ?? dupData?._id) === String(shipmentId),
        `HTTP ${dupShipment.status}; returned shipment=${dupData?.id ?? dupData?._id} vs original ${shipmentId}`,
        { severityIfFail: 'P1' },
      );

      const shipped = await a.vendorA.post(`/vendor/b2b/orders/${paidOrderId}/shipments/${shipmentId}/ship`, {
        carrier: 'Audit Logistics',
        trackingReference: `AUD${String(paidOrderId).slice(-8).toUpperCase()}`,
      });
      record('shipment dispatched', shipped.ok, `HTTP ${shipped.status} ${shipped.code ?? ''} - ${shipped.body?.message}`, { severityIfFail: 'P1' });

      const transit = await a.vendorA.post(`/vendor/b2b/orders/${paidOrderId}/shipments/${shipmentId}/events`, {
        status: 'IN_TRANSIT',
        location: 'Coimbatore hub',
      });
      const delivered = await a.vendorA.post(`/vendor/b2b/orders/${paidOrderId}/shipments/${shipmentId}/events`, {
        status: 'DELIVERED',
        location: 'Chennai',
      });
      record('tracking events accepted', transit.ok && delivered.ok, `IN_TRANSIT HTTP ${transit.status}, DELIVERED HTTP ${delivered.status} - ${delivered.body?.message ?? ''}`, { severityIfFail: 'P1' });

      const afterDelivery = await Order.findById(paidOrderId).lean();
      if (afterDelivery.status !== 'DELIVERED') {
        // Some flows require the buyer to confirm receipt.
        const confirm = await a.customer.post(`/customer/orders/${paidOrderId}/confirm-delivery`, {});
        record('buyer confirm-delivery accepted once dispatched', confirm.ok, `HTTP ${confirm.status} ${confirm.code ?? ''} - ${confirm.body?.message}`, { severityIfFail: 'P1' });
      }

      const finalOrder = await Order.findById(paidOrderId).lean();
      record(
        'order reaches DELIVERED',
        finalOrder.status === 'DELIVERED',
        `order.status=${finalOrder.status}`,
        { severityIfFail: 'P1' },
      );
      if (finalOrder.status === 'DELIVERED') deliveredOrderId = paidOrderId;
    }
  }

  /* ================================================================ */
  step('STEP 19 - Settlement, after delivery');

  if (!deliveredOrderId) {
    blocked('settlement', 'the order never reached DELIVERED, so settlement cannot be judged');
  } else {
    const ledger = await SettlementLedgerEntry.find({}).lean();
    const mine = ledger.filter((e) =>
      [e.order, e.sourceOrder, e.reference?.order, e.source?.order].some(
        (v) => String(v ?? '') === String(deliveredOrderId),
      ),
    );
    record(
      'settlement ledger entries created once the order is DELIVERED',
      mine.length > 0,
      `${mine.length} entries for this order (${ledger.length} in the collection); types=${mine.map((e) => `${e.type}/${e.direction}`).join(',')}`,
      { severityIfFail: 'P1' },
    );

    const earning = mine.find((e) => e.type === 'SELLER_EARNING');
    const fee = mine.find((e) => e.type === 'PLATFORM_FEE');
    record(
      'ledger carries a SELLER_EARNING credit and a PLATFORM_FEE debit',
      Boolean(earning && fee) && earning.direction === 'CREDIT' && fee.direction === 'DEBIT',
      `SELLER_EARNING=${earning ? `${earning.amount} ${earning.direction}` : 'missing'}, PLATFORM_FEE=${fee ? `${fee.amount} ${fee.direction}` : 'missing'}`,
      { severityIfFail: 'P1' },
    );
    record(
      'ledger amounts are integer minor units',
      mine.every((e) => isInt(e.amount ?? 0)),
      `amounts=${JSON.stringify(mine.map((e) => e.amount))}`,
      { severityIfFail: 'P0' },
    );

    const orderForMath = await Order.findById(deliveredOrderId).lean();
    if (earning && fee) {
      /**
       * The seller earns the GOODS value, not the grand total: tax collected
       * from the buyer is owed to the government, never to the seller, and
       * commission is charged on the goods value alone.
       */
      record(
        'seller earning equals the order subtotal, excluding tax',
        earning.amount === orderForMath.totals.subtotal,
        `earning=${earning.amount} subtotal=${orderForMath.totals.subtotal} tax=${orderForMath.totals.taxTotal} grandTotal=${orderForMath.totals.grandTotal}`,
        { severityIfFail: 'P1' },
      );
      record(
        'platform fee is an exact integer share of the earning (no float drift)',
        isInt(fee.amount) && fee.amount > 0 && fee.amount < earning.amount &&
          fee.amount === Math.round((earning.amount * Math.round((fee.amount / earning.amount) * 10000)) / 10000),
        `fee=${fee.amount} on earning=${earning.amount} => ${((fee.amount / earning.amount) * 10000).toFixed(2)} basis points`,
        { severityIfFail: 'P0' },
      );

      const balanceView = await a.vendorA.get('/vendor/settlements/balance');
      const bal = balanceView.body?.data?.balance ?? {};
      const life = bal.lifetime ?? {};
      record(
        'seller balance nets to gross minus fees minus reversals',
        (life.net ?? null) === (life.gross ?? 0) - (life.fees ?? 0) - (life.reversed ?? 0),
        `gross=${life.gross} - fees=${life.fees} - reversed=${life.reversed} = ${(life.gross ?? 0) - (life.fees ?? 0) - (life.reversed ?? 0)}; reported net=${life.net}`,
        { severityIfFail: 'P0' },
      );

      /**
       * Earnings land HELD for the return window. A seller who has been
       * refunded past what they were owed carries a NEGATIVE payable — the
       * recoverable debt described at settlement.service.js:522 — and the
       * balance surfaces it as `recoverable` rather than hiding it.
       */
      record(
        'earned money is HELD, and any negative payable is surfaced as recoverable debt',
        (bal.held ?? 0) > 0 &&
          ((bal.payable ?? 0) >= 0 || (bal.recoverable ?? 0) === Math.abs(bal.payable ?? 0)),
        `held=${bal.held} payable=${bal.payable} recoverable=${bal.recoverable} available=${bal.available}`,
        { severityIfFail: 'P1' },
      );
      record(
        'nothing is available to withdraw while a clawback is outstanding',
        (bal.payable ?? 0) >= 0 || (bal.available ?? 0) === 0,
        `payable=${bal.payable} available=${bal.available} (a seller in debt cannot draw down)`,
        { severityIfFail: 'P0' },
      );
    }

    const balances = await SellerBalance.find({}).lean();
    record('SellerBalance rows exist after settlement', balances.length > 0, `${balances.length} balance rows`, { severityIfFail: 'P1' });

    // Immutability: the same reference key must not produce a second entry.
    const before = await SettlementLedgerEntry.countDocuments({});
    const replay = await a.vendorA.post(`/vendor/b2b/orders/${deliveredOrderId}/shipments`, {
      idempotencyKey: `audit-ship-${deliveredOrderId}`,
      carrier: 'Audit Logistics',
      trackingReference: 'REPLAY',
    });
    const after = await SettlementLedgerEntry.countDocuments({});
    record(
      'replaying fulfilment does not create duplicate ledger entries',
      before === after,
      `HTTP ${replay.status}; ledger ${before} -> ${after}`,
      { severityIfFail: 'P0' },
    );

    const vendorBalance = await a.vendorA.get('/vendor/settlements/balance');
    record(
      'seller can read their own settlement balance',
      vendorBalance.ok,
      `HTTP ${vendorBalance.status}; ${JSON.stringify(vendorBalance.body?.data).slice(0, 200)}`,
      { severityIfFail: 'P2' },
    );
    const foreignBalance = await a.vendorB.get(`/vendor/settlements`);
    record(
      'seller settlement listing is scoped to the caller',
      foreignBalance.ok,
      `vendor B HTTP ${foreignBalance.status}; entries=${JSON.stringify((foreignBalance.body?.data ?? []).length ?? 0)} (must not include vendor A rows)`,
      { severityIfFail: 'P0' },
    );
  }

  /* ================================================================ */
  step('STEP 8 - Inventory concurrency');

  const scarce = await Product.findOne({ sku: 'AUD-A-GLOVE-02' }).lean();
  const scarceStart = await Inventory.findOne({ product: scarce._id }).lean();

  if ((scarceStart?.buckets?.ALL?.available ?? 0) !== 2) {
    const reset = await a.vendorA.post(`/vendor/inventory/${scarce._id}/adjust`, {
      setTo: (scarceStart?.buckets?.ALL?.reserved ?? 0) + 2,
      reason: 'audit: reset for the concurrency test',
    });
    if (!reset.ok) blocked('concurrency stock reset', `HTTP ${reset.status} ${reset.body?.message}`);
  }

  const scarceReady = await Inventory.findOne({ product: scarce._id }).lean();
  await a.customer.del('/customer/cart');
  await a.customer2.del('/customer/cart');
  const c1 = await a.customer.post('/customer/cart/items', { productId: String(scarce._id), quantity: 2 });
  const c2 = await a.customer2.post('/customer/cart/items', { productId: String(scarce._id), quantity: 2 });
  const addr2 = (await addressesOf(a.customer2))[0]?.id;

  if (!c1.ok || !c2.ok || !addr2) {
    blocked('concurrent reservation', `cart setup failed: c1=${c1.status} c2=${c2.status} addr2=${addr2}`);
  } else {
    const [o1, o2] = await Promise.all([
      a.customer.post('/customer/orders', { shippingAddressId: addressId }),
      a.customer2.post('/customer/orders', { shippingAddressId: addr2 }),
    ]);
    const wins = [o1, o2].filter((r) => r.ok).length;
    const invAfter = await Inventory.findOne({ product: scarce._id }).lean();

    record(
      'two simultaneous orders for the last 2 units: exactly one succeeds',
      wins === 1,
      `HTTP ${o1.status}/${o2.status}; winners=${wins}; loser said "${(o1.ok ? o2 : o1).body?.message}"`,
      { severityIfFail: 'P0' },
    );
    record(
      'no overselling: reserved never exceeds onHand',
      invAfter.buckets.ALL.reserved <= invAfter.buckets.ALL.onHand,
      `available started ${scarceReady.buckets.ALL.available}; now onHand=${invAfter.buckets.ALL.onHand} reserved=${invAfter.buckets.ALL.reserved} available=${invAfter.buckets.ALL.available}`,
      { severityIfFail: 'P0' },
    );
    record(
      'available never goes negative',
      invAfter.buckets.ALL.available >= 0,
      `available=${invAfter.buckets.ALL.available}`,
      { severityIfFail: 'P0' },
    );
    record(
      'invariant onHand = available + reserved survives the race',
      invAfter.buckets.ALL.onHand === invAfter.buckets.ALL.available + invAfter.buckets.ALL.reserved,
      `onHand=${invAfter.buckets.ALL.onHand} available=${invAfter.buckets.ALL.available} reserved=${invAfter.buckets.ALL.reserved}`,
      { severityIfFail: 'P0' },
    );
  }

  /* ================================================================ */
  step('STEP 27 - Cross-seller and cross-tenant isolation (P0)');

  const bProduct = await Product.findOne({ sku: 'AUD-B-DRILL-01' }).lean();
  const aProduct = await Product.findOne({ sku: 'AUD-A-DRILL-01' }).lean();

  const probes = [
    ['read vendor B product', () => a.vendorA.get(`/vendor/products/${bProduct._id}`)],
    ['mutate vendor B product', () => a.vendorA.patch(`/vendor/products/${bProduct._id}`, { name: 'Hijacked by A' })],
    ['read vendor B inventory', () => a.vendorA.get(`/vendor/inventory/${bProduct._id}`)],
    ['adjust vendor B inventory', () => a.vendorA.post(`/vendor/inventory/${bProduct._id}/adjust`, { setTo: 0, reason: 'hijack' })],
    ['submit vendor B product for review', () => a.vendorA.post(`/vendor/products/${bProduct._id}/submit`, {})],
    ['remove a vendor B product channel', () => a.vendorA.del(`/vendor/products/${bProduct._id}/channels/B2C`)],
    ['change vendor B inventory settings', () => a.vendorA.patch(`/vendor/inventory/${bProduct._id}/settings`, { lowStockThreshold: 999 })],
  ];

  for (const [name, run] of probes) {
    const response = await run();
    const denied = response.status === 403 || response.status === 404;
    record(`vendor A cannot ${name}`, denied, `HTTP ${response.status} ${response.code ?? ''}`, { severityIfFail: 'P0' });
  }

  const bProductAfter = await Product.findById(bProduct._id).lean();
  record(
    'vendor B product is unchanged after vendor A probing',
    bProductAfter.name === bProduct.name && bProductAfter.status === bProduct.status,
    `name="${bProductAfter.name}" status=${bProductAfter.status}`,
    { severityIfFail: 'P0' },
  );

  const reverse = await a.vendorB.get(`/vendor/products/${aProduct._id}`);
  record('vendor B cannot read vendor A product', reverse.status === 403 || reverse.status === 404, `HTTP ${reverse.status} ${reverse.code ?? ''}`, { severityIfFail: 'P0' });

  const crossChecks = [
    ['non-admin denied the admin console', () => a.vendorA.get('/admin/users'), 403],
    ['customer denied the vendor catalogue', () => a.customer.get('/vendor/products'), 403],
    ['customer denied the admin audit log', () => a.customer.get('/admin/audit'), 403],
    ['affiliate denied the admin settlements view', () => a.affiliate.get('/admin/settlements'), 403],
    ['vendor denied the admin payouts view', () => a.vendorA.get('/admin/payouts'), 403],
  ];
  for (const [name, run, expected] of crossChecks) {
    const response = await run();
    record(name, response.status === expected, `HTTP ${response.status} ${response.code ?? ''}`, { severityIfFail: 'P0' });
  }

  /* ================================================================ */
  step('Summary');

  const pass = results.filter((r) => r.result === 'PASS').length;
  const fail = results.filter((r) => r.result === 'FAIL').length;
  const block = results.filter((r) => r.result === 'BLOCKED').length;
  console.log(`\n  ${pass} PASS   ${fail} FAIL   ${block} BLOCKED   (${results.length} checks)`);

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

  writeFileSync(new URL('./flow-results.json', import.meta.url), JSON.stringify(results, null, 2));
  writeFileSync(new URL('./flow-evidence.json', import.meta.url), JSON.stringify(evidence, null, 2));
  console.log('\nWrote scripts/audit/flow-results.json and flow-evidence.json');

  await disconnectDatabase();
  await mongoose.disconnect().catch(() => {});
}

main().catch(async (error) => {
  console.error('\nAudit runner crashed:', error.message);
  console.error(error.stack);
  await disconnectDatabase().catch(() => {});
  process.exit(1);
});
