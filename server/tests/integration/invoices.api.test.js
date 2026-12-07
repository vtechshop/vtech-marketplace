import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { asLegacySharedOrder } from '../helpers/legacySharedOrder.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import Order from '../../src/models/Order.js';
import Product from '../../src/models/Product.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import Invoice from '../../src/models/Invoice.js';
import InvoiceCounter from '../../src/models/InvoiceCounter.js';
import inventoryService from '../../src/services/inventory.service.js';
import { financialYearOf, formatInvoiceNumber } from '../../src/services/invoice.service.js';
import { renderInvoicePdf, amountInWords } from '../../src/services/invoicePdf.js';
import { signAccessToken } from '../../src/utils/token.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  INVOICES — one per seller per order, issued once the order has shipped
 * ==========================================================================
 *
 * Orders are placed and paid through the real API. Most tests then move the
 * order to SHIPPED directly: the subject here is the invoice, not shipping,
 * and a shared (multi-seller) order cannot be shipped through the seller flow
 * at all today (fulfilment refuses status moves on shared orders). One test
 * ships a sole-seller order the real way, end to end.
 */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const VENDOR_ORDERS = '/api/v1/vendor/b2b/orders';
const ADMIN_ORDERS = '/api/v1/admin/orders';

/* ------------------------------------------------------------------ setup */

async function vendorAccount(profile = {}) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  if (Object.keys(profile).length) await SellerProfile.updateOne({ _id: seller._id }, { $set: profile });
  return { ...account, seller };
}

async function retailProduct(seller, overrides = {}) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig(overrides) });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 100, 'buckets.ALL.available': 100 } });
  return product;
}

async function payFor(token, orderId) {
  const initiated = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);
  await authed(token)
    .post(`${PAYMENTS}/${paymentId}/verify`)
    .send({
      providerPayload: {
        outcome: PROVIDER_OUTCOME.PAID,
        signature: signResult({
          providerPaymentId: payment.providerPaymentId,
          amount: payment.amount,
          currency: payment.currency,
          outcome: PROVIDER_OUTCOME.PAID,
        }),
      },
    });
}

async function placeOrder(customer, products, { pay = true } = {}) {
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  for (const product of products) {
    await authed(customer.token).post(`${CART}/items`).send({ productId: String(product._id), quantity: 2 });
  }
  const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  if (placed.status !== 201) throw new Error(`checkout failed: ${placed.status} ${JSON.stringify(placed.body)}`);
  const orderId = placed.body.data.order.id;
  if (pay) await payFor(customer.token, orderId);
  return orderId;
}

/** Marks the order shipped, as fulfilment would have. */
const markShipped = (orderId) =>
  Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.SHIPPED, 'fulfillment.shippedAt': new Date() } });

async function soleSellerShipped(profile) {
  const vendor = await vendorAccount(profile);
  const product = await retailProduct(vendor.seller);
  const customer = await registerAndLogin();
  const orderId = await placeOrder(customer, [product]);
  await markShipped(orderId);
  return { vendor, product, customer, orderId };
}

async function sharedShipped() {
  const alice = await vendorAccount({ businessName: 'Alice Tools', gstNumber: '27AAPFU0939F1ZV' });
  const bob = await vendorAccount({ businessName: 'Bob Supplies' });
  const aliceProduct = await retailProduct(alice.seller);
  const bobProduct = await retailProduct(bob.seller);
  const customer = await registerAndLogin();
  // One seller per order at checkout now, so a shared order is one placed and
  // paid before that rule: Alice's order through the real routes, rewritten as
  // the old checkout wrote the combined basket (tests/helpers/legacySharedOrder.js).
  const orderId = await placeOrder(customer, [aliceProduct]);
  await asLegacySharedOrder(orderId, [{ product: bobProduct, quantity: 2 }]);
  await markShipped(orderId);
  return { alice, bob, aliceProduct, bobProduct, customer, orderId };
}

async function adminSession() {
  const admin = await registerAndLogin();
  await User.updateOne({ _id: admin.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: admin.email, password: admin.password });
  return { ...admin, token: login.body.data.accessToken };
}

const binary = (res, callback) => {
  const chunks = [];
  res.on('data', (chunk) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};
const getPdf = (token, path) => authed(token).get(path).buffer(true).parse(binary);
const listInvoices = (token, orderId) => authed(token).get(`${ORDERS}/${orderId}/invoices`);

/* ========================================================================== */

describe('a customer and their own invoice', () => {
  it('gets one invoice for a shipped sole-seller order, numbered by the server, with the order\'s own money', async () => {
    const { customer, orderId, vendor } = await soleSellerShipped();
    const order = await Order.findById(orderId);

    const res = await listInvoices(customer.token, orderId);

    expect(res.status).toBe(200);
    expect(res.body.data.available).toBe(true);
    expect(res.body.data.invoices).toHaveLength(1);
    const [invoice] = res.body.data.invoices;
    expect(invoice.invoiceNumber).toBe(formatInvoiceNumber(financialYearOf(new Date(invoice.issuedAt)), 1));
    expect(invoice.invoiceNumber).toMatch(/^INV\/\d{2}-\d{2}\/\d{6}$/);
    expect(invoice.orderNumber).toBe(order.orderNumber);
    expect(invoice.seller.businessName).toBe(vendor.seller.businessName);
    expect(invoice.totals).toEqual({
      subtotal: order.totals.subtotal,
      taxTotal: order.totals.taxTotal,
      deliveryTotal: order.totals.deliveryTotal,
      discountTotal: order.totals.discountTotal,
      grandTotal: order.totals.grandTotal,
    });
    expect(invoice.sharedOrder).toBe(false);
  });

  it('a request cannot choose the invoice number: none is read from the request', async () => {
    const { customer, orderId } = await soleSellerShipped();
    const res = await authed(customer.token)
      .get(`${ORDERS}/${orderId}/invoices`)
      .query({ invoiceNumber: 'INV/99-00/999999' });
    expect(res.body.data.invoices[0].invoiceNumber).not.toBe('INV/99-00/999999');
    expect(await Invoice.countDocuments({ invoiceNumber: 'INV/99-00/999999' })).toBe(0);
  });

  it('asking again — or downloading — returns the same invoice and number, never a second one', async () => {
    const { customer, orderId } = await soleSellerShipped();
    const first = (await listInvoices(customer.token, orderId)).body.data.invoices[0];
    const second = (await listInvoices(customer.token, orderId)).body.data.invoices[0];
    await getPdf(customer.token, `${ORDERS}/${orderId}/invoices/${first.id}/pdf`);
    await getPdf(customer.token, `${ORDERS}/${orderId}/invoices/${first.id}/pdf?download=1`);

    expect(second.id).toBe(first.id);
    expect(second.invoiceNumber).toBe(first.invoiceNumber);
    expect(await Invoice.countDocuments({ order: orderId })).toBe(1);
  });

  it('many requests at once still make exactly one invoice, and use one number', async () => {
    const { customer, orderId, vendor } = await soleSellerShipped();

    const results = await Promise.all(Array.from({ length: 6 }, () => listInvoices(customer.token, orderId)));

    for (const res of results) expect(res.status).toBe(200);
    const numbers = new Set(results.map((res) => res.body.data.invoices[0].invoiceNumber));
    expect(numbers.size).toBe(1);
    expect(await Invoice.countDocuments({ order: orderId })).toBe(1);
    const counter = await InvoiceCounter.findOne({ seller: vendor.seller._id });
    expect(counter.sequence).toBe(1);
  });

  it('the PDF is a real PDF of THAT invoice, and renders identically every time', async () => {
    const { customer, orderId } = await soleSellerShipped();
    const invoice = (await listInvoices(customer.token, orderId)).body.data.invoices[0];

    const shown = await getPdf(customer.token, `${ORDERS}/${orderId}/invoices/${invoice.id}/pdf`);
    const downloaded = await getPdf(customer.token, `${ORDERS}/${orderId}/invoices/${invoice.id}/pdf?download=1`);

    expect(shown.status).toBe(200);
    expect(shown.headers['content-type']).toBe('application/pdf');
    expect(shown.headers['content-disposition']).toBe(`inline; filename="${invoice.invoiceNumber.replace(/\//g, '-')}.pdf"`);
    expect(downloaded.headers['content-disposition']).toMatch(/^attachment; /);
    expect(shown.headers['cache-control']).toBe('private, no-store');
    expect(shown.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(shown.body.equals(downloaded.body)).toBe(true);

    const stored = await Invoice.findById(invoice.id);
    expect((await renderInvoicePdf(stored)).equals(shown.body)).toBe(true);
  });

  it('a sole seller\'s invoice shipped the real way — process, ready, ship — is issued too', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const customer = await registerAndLogin();
    const orderId = await placeOrder(customer, [product]);

    expect((await listInvoices(customer.token, orderId)).body.data.available).toBe(false);

    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/process`).send({});
    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/ready-to-ship`).send({});
    const shipment = await authed(vendor.token)
      .post(`${VENDOR_ORDERS}/${orderId}/shipments`)
      .send({ idempotencyKey: `ship-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD123456' });
    await authed(vendor.token).post(`${VENDOR_ORDERS}/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`).send({});
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.SHIPPED);

    const res = await listInvoices(customer.token, orderId);
    expect(res.body.data.available).toBe(true);
    expect(res.body.data.invoices).toHaveLength(1);
  });

  it('issuing an invoice does not move the order or its payment', async () => {
    const { customer, orderId } = await soleSellerShipped();
    const before = await Order.findById(orderId).lean();
    await listInvoices(customer.token, orderId);
    const after = await Order.findById(orderId).lean();
    expect(after.status).toBe(before.status);
    expect(after.paymentStatus).toBe(before.paymentStatus);
    expect(after.statusHistory).toHaveLength(before.statusHistory.length);
  });
});

describe('when an invoice exists', () => {
  it('not before the order has shipped: no invoice, a reason, and nothing written', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const customer = await registerAndLogin();
    const orderId = await placeOrder(customer, [product]); // paid, CONFIRMED

    const res = await listInvoices(customer.token, orderId);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      available: false,
      reason: 'The invoice is issued once the order has been shipped.',
      invoices: [],
    });
    expect(await Invoice.countDocuments({ order: orderId })).toBe(0);
  });

  it('never for a cancelled order', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const customer = await registerAndLogin();
    const orderId = await placeOrder(customer, [product], { pay: false });
    const cancelled = await authed(customer.token).post(`${ORDERS}/${orderId}/cancel`).send({ reason: 'Changed my mind' });
    expect(cancelled.status).toBe(200);

    const res = await listInvoices(customer.token, orderId);
    expect(res.body.data.available).toBe(false);
    expect(res.body.data.reason).toMatch(/cancelled/);
    const pdf = await getPdf(customer.token, `${ORDERS}/${orderId}/invoices/${'a'.repeat(24)}/pdf`);
    expect(pdf.status).toBe(404);
    expect(await Invoice.countDocuments({ order: orderId })).toBe(0);
  });
});

describe('several sellers on one order', () => {
  it('one invoice per seller, each naming its own seller and only that seller\'s lines', async () => {
    const { customer, orderId, alice, bob, aliceProduct, bobProduct } = await sharedShipped();

    const invoices = (await listInvoices(customer.token, orderId)).body.data.invoices;
    expect(invoices).toHaveLength(2);
    expect(await Invoice.countDocuments({ order: orderId })).toBe(2);

    const aliceInvoice = await Invoice.findOne({ order: orderId, seller: alice.seller._id });
    const bobInvoice = await Invoice.findOne({ order: orderId, seller: bob.seller._id });
    expect(aliceInvoice.sellerSnapshot.businessName).toBe('Alice Tools');
    expect(bobInvoice.sellerSnapshot.businessName).toBe('Bob Supplies');
    expect(aliceInvoice.lines.map((line) => line.sku)).toEqual([aliceProduct.sku]);
    expect(bobInvoice.lines.map((line) => line.sku)).toEqual([bobProduct.sku]);
    // Each seller's series starts at its own 1.
    expect(aliceInvoice.sequence).toBe(1);
    expect(bobInvoice.sequence).toBe(1);
  });

  it('the shared delivery charge is the order\'s, never put on one seller\'s bill', async () => {
    const { customer, orderId, alice } = await sharedShipped();
    await listInvoices(customer.token, orderId);
    const order = await Order.findById(orderId);
    const invoice = await Invoice.findOne({ order: orderId, seller: alice.seller._id });

    const ownLines = order.items.filter((item) => String(item.seller) === String(alice.seller._id));
    expect(invoice.sharedOrder).toBe(true);
    expect(invoice.totals.deliveryTotal).toBeNull();
    expect(invoice.totals.discountTotal).toBeNull();
    expect(invoice.totals.subtotal).toBe(ownLines.reduce((total, item) => total + item.lineSubtotal, 0));
    expect(invoice.totals.taxTotal).toBe(ownLines.reduce((total, item) => total + item.taxAmount, 0));
    expect(invoice.totals.grandTotal).toBe(ownLines.reduce((total, item) => total + item.lineTotal, 0));
    expect(invoice.orderLevel.deliveryTotal).toBe(order.totals.deliveryTotal);
    expect(invoice.orderLevel.grandTotal).toBe(order.totals.grandTotal);
  });
});

describe('frozen at the moment of issue', () => {
  it('a later edit to the seller\'s name, GSTIN or address does not rewrite an issued invoice', async () => {
    const { customer, orderId, vendor } = await soleSellerShipped({
      businessName: 'Original Traders',
      gstNumber: '27AAPFU0939F1ZV',
      address: { line1: '1 Old Road', city: 'Pune', state: 'Maharashtra', country: 'India', pincode: '411001' },
    });
    const issued = (await listInvoices(customer.token, orderId)).body.data.invoices[0];
    const pdfBefore = (await getPdf(customer.token, `${ORDERS}/${orderId}/invoices/${issued.id}/pdf`)).body;

    await SellerProfile.updateOne(
      { _id: vendor.seller._id },
      { $set: { businessName: 'Renamed Traders', gstNumber: null, address: { line1: '9 New Road', city: 'Mumbai' } } },
    );

    const again = (await listInvoices(customer.token, orderId)).body.data.invoices[0];
    expect(again.seller).toEqual({ businessName: 'Original Traders', gstNumber: '27AAPFU0939F1ZV' });
    const stored = await Invoice.findById(issued.id);
    expect(stored.sellerSnapshot.address.line1).toBe('1 Old Road');
    const pdfAfter = (await getPdf(customer.token, `${ORDERS}/${orderId}/invoices/${issued.id}/pdf`)).body;
    expect(pdfAfter.equals(pdfBefore)).toBe(true);
  });

  it('prices and tax come from the order, not from what the product costs today', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const customer = await registerAndLogin();
    const orderId = await placeOrder(customer, [product]);
    const [item] = (await Order.findById(orderId)).items;

    // The product changes after the sale: a new price and a new tax rate.
    await Product.updateOne(
      { _id: product._id },
      { $set: { 'b2c.retailPrice': item.unitPrice * 3, 'b2c.mrp': item.unitPrice * 3, 'b2c.taxRateBasisPoints': 2800 } },
    );
    await markShipped(orderId);

    await listInvoices(customer.token, orderId);
    const [line] = (await Invoice.findOne({ order: orderId })).lines;
    expect(line.unitPrice).toBe(item.unitPrice);
    expect(line.lineSubtotal).toBe(item.lineSubtotal);
    expect(line.taxRateBasisPoints).toBe(item.taxRateBasisPoints);
    expect(line.taxAmount).toBe(item.taxAmount);
    expect(line.lineTotal).toBe(item.lineTotal);
  });

  it('a seller without a GSTIN gets an invoice without one — nothing is filled in', async () => {
    const { customer, orderId } = await soleSellerShipped({ gstNumber: null, address: null });
    const [invoice] = (await listInvoices(customer.token, orderId)).body.data.invoices;
    expect(invoice.seller.gstNumber).toBeNull();
    const stored = await Invoice.findById(invoice.id);
    expect(stored.sellerSnapshot.gstNumber).toBeNull();
    expect(stored.sellerSnapshot.address).toBeNull();
  });

  it('a seller with a GSTIN has it on the invoice, exactly as recorded', async () => {
    const { customer, orderId } = await soleSellerShipped({ gstNumber: '29ABCDE1234F1Z5' });
    const [invoice] = (await listInvoices(customer.token, orderId)).body.data.invoices;
    expect(invoice.seller.gstNumber).toBe('29ABCDE1234F1Z5');
  });
});

describe('who may see an invoice', () => {
  it('nobody signed out', async () => {
    const { orderId } = await soleSellerShipped();
    expect((await api().get(`${ORDERS}/${orderId}/invoices`)).status).toBe(401);
    expect((await api().get(`${VENDOR_ORDERS}/${orderId}/invoice`)).status).toBe(401);
    expect((await api().get(`${ADMIN_ORDERS}/${orderId}/invoices`)).status).toBe(401);
  });

  it('another customer: not found — the same answer as an order that does not exist', async () => {
    const { orderId, customer } = await soleSellerShipped();
    const invoice = (await listInvoices(customer.token, orderId)).body.data.invoices[0];
    const stranger = await registerAndLogin();

    const list = await listInvoices(stranger.token, orderId);
    const pdf = await getPdf(stranger.token, `${ORDERS}/${orderId}/invoices/${invoice.id}/pdf`);
    const link = await authed(stranger.token).get(`${ORDERS}/${orderId}/invoices/${invoice.id}/link`);
    const nowhere = await listInvoices(stranger.token, 'b'.repeat(24));

    for (const res of [list, pdf, link]) expect(res.status).toBe(404);
    expect(list.body.message).toBe(nowhere.body.message);
  });

  it('an invoice id from someone else\'s order, under your own order, is not found', async () => {
    const mine = await soleSellerShipped();
    const theirs = await soleSellerShipped();
    const theirInvoice = (await listInvoices(theirs.customer.token, theirs.orderId)).body.data.invoices[0];

    const res = await getPdf(mine.customer.token, `${ORDERS}/${mine.orderId}/invoices/${theirInvoice.id}/pdf`);
    expect(res.status).toBe(404);
  });

  it('a seller sees only their own invoice on a shared order, and nothing on an order they are not part of', async () => {
    const { orderId, alice, bob, aliceProduct, bobProduct } = await sharedShipped();
    const outsider = await vendorAccount();

    const aliceRes = await authed(alice.token).get(`${VENDOR_ORDERS}/${orderId}/invoice`);
    expect(aliceRes.status).toBe(200);
    expect(aliceRes.body.data.invoice.seller.businessName).toBe('Alice Tools');
    expect(aliceRes.body.data.invoice.lineCount).toBe(1);
    expect(JSON.stringify(aliceRes.body)).not.toContain('Bob Supplies');
    expect(JSON.stringify(aliceRes.body)).not.toContain(bobProduct.sku);

    // Bob's invoice was not issued by Alice asking; Alice's request touched only Alice's.
    expect(await Invoice.countDocuments({ order: orderId, seller: bob.seller._id })).toBe(0);

    const alicePdf = await getPdf(alice.token, `${VENDOR_ORDERS}/${orderId}/invoice/pdf`);
    expect(alicePdf.status).toBe(200);
    const aliceStored = await Invoice.findOne({ order: orderId, seller: alice.seller._id });
    expect(alicePdf.body.equals(await renderInvoicePdf(aliceStored))).toBe(true);
    expect(aliceStored.lines.map((line) => line.sku)).toEqual([aliceProduct.sku]);

    for (const path of ['invoice', 'invoice/pdf', 'invoice/link']) {
      const res = await authed(outsider.token).get(`${VENDOR_ORDERS}/${orderId}/${path}`);
      expect(res.status).toBe(404);
    }
  });

  it('a customer cannot use the seller or admin routes', async () => {
    const { orderId, customer } = await soleSellerShipped();
    expect((await authed(customer.token).get(`${VENDOR_ORDERS}/${orderId}/invoice`)).status).toBe(403);
    expect((await authed(customer.token).get(`${ADMIN_ORDERS}/${orderId}/invoices`)).status).toBe(403);
  });

  it('an administrator sees every seller\'s invoice, under the permission that reads orders', async () => {
    const { orderId } = await sharedShipped();
    const admin = await adminSession();

    const list = await authed(admin.token).get(`${ADMIN_ORDERS}/${orderId}/invoices`);
    expect(list.status).toBe(200);
    expect(list.body.data.invoices).toHaveLength(2);

    const pdf = await getPdf(admin.token, `${ADMIN_ORDERS}/${orderId}/invoices/${list.body.data.invoices[0].id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('the five-minute file link', () => {
  it('opens the PDF without a session, and only that PDF', async () => {
    const { customer, orderId } = await soleSellerShipped();
    const invoice = (await listInvoices(customer.token, orderId)).body.data.invoices[0];

    const link = await authed(customer.token).get(`${ORDERS}/${orderId}/invoices/${invoice.id}/link`);
    expect(link.status).toBe(200);
    expect(link.body.data.path).toMatch(/^\/invoices\/file\?token=/);
    expect(link.body.data.downloadPath).toBe(`${link.body.data.path}&download=1`);

    const file = await api().get(`/api/v1${link.body.data.path}`).buffer(true).parse(binary);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    const stored = await Invoice.findById(invoice.id);
    expect(file.body.equals(await renderInvoicePdf(stored))).toBe(true);

    const download = await api().get(`/api/v1${link.body.data.downloadPath}`).buffer(true).parse(binary);
    expect(download.headers['content-disposition']).toMatch(/^attachment; /);
  });

  it('refuses a tampered token, a session token, and the link used as a session', async () => {
    const { customer, orderId } = await soleSellerShipped();
    const invoice = (await listInvoices(customer.token, orderId)).body.data.invoices[0];
    const { path } = (await authed(customer.token).get(`${ORDERS}/${orderId}/invoices/${invoice.id}/link`)).body.data;
    const token = decodeURIComponent(path.split('token=')[1]);

    const tampered = await api().get('/api/v1/invoices/file').query({ token: `${token.slice(0, -2)}xx` });
    expect(tampered.status).toBe(401);

    const sessionToken = signAccessToken({ userId: customer.user.id, roles: ['CUSTOMER'], permissions: [], tokenVersion: 0 });
    const asFile = await api().get('/api/v1/invoices/file').query({ token: sessionToken });
    expect(asFile.status).toBe(401);

    const asSession = await authed(token).get(`${ORDERS}/${orderId}/invoices`);
    expect(asSession.status).toBe(401);
  });
});

describe('numbering', () => {
  it('follows the Indian financial year, by the date in India', () => {
    expect(financialYearOf(new Date('2026-03-31T18:29:59Z'))).toBe('25-26'); // 23:59:59 IST, 31 March
    expect(financialYearOf(new Date('2026-03-31T18:30:00Z'))).toBe('26-27'); // 00:00 IST, 1 April
    expect(financialYearOf(new Date('2027-01-15T10:00:00Z'))).toBe('26-27');
    expect(formatInvoiceNumber('25-26', 123)).toBe('INV/25-26/000123');
    expect(formatInvoiceNumber('25-26', 123)).toHaveLength(16);
  });

  it('counts each seller\'s invoices in their own series', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const numbers = [];
    for (let index = 0; index < 3; index += 1) {
      const customer = await registerAndLogin();
      const orderId = await placeOrder(customer, [product]);
      await markShipped(orderId);
      numbers.push((await listInvoices(customer.token, orderId)).body.data.invoices[0].invoiceNumber);
    }
    expect(numbers.map((number) => number.slice(-6))).toEqual(['000001', '000002', '000003']);
  });

  it('writes the amount in words with Indian grouping', () => {
    expect(amountInWords(125050)).toBe('Rupees One Thousand Two Hundred Fifty and Fifty Paise Only');
    expect(amountInWords(12345678900)).toBe(
      'Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine Only',
    );
  });
});
