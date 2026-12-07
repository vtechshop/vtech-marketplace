import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import env from '../config/env.js';
import Invoice from '../models/Invoice.js';
import InvoiceCounter from '../models/InvoiceCounter.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../utils/withTransaction.js';
import { ORDER_STATUS } from '../constants/status.js';
import { getForCustomer, getForAdmin } from './order.service.js';
import { getForSeller } from './fulfillment.service.js';

/**
 * ==========================================================================
 *  INVOICES — one per seller per order, issued once, never renumbered
 * ==========================================================================
 *
 * WHEN. An invoice is issued the first time one is asked for after the goods
 * have left the seller: the order is SHIPPED or anywhere after it. Every one of
 * those states is only reachable through SHIPPED (order.stateMachine.js), and a
 * CANCELLED order never passed through it, so a cancelled order is never
 * invoiced. Nothing here moves an order's status.
 *
 * ONCE. The unique (order, seller) index means one invoice per seller per
 * order. Issuing reads first, and the number is drawn from the seller's counter
 * inside the same transaction that writes the invoice, so a second request — or
 * a simultaneous one — gets the same invoice and the same number, and a race
 * the loser aborts takes its counter increment back with it.
 *
 * WHO. Every lookup starts from the order as the caller may see it — the
 * customer's own order, an order that includes the calling seller, or any
 * order for an administrator — and the invoice is then looked up under THAT
 * order. A seller's lookup is additionally pinned to their own seller id, from
 * their session, never from the request. An invoice id on its own opens
 * nothing; an id that is not the caller's answers exactly as one that does not
 * exist.
 */

/** Every status an order can only reach by being shipped first. */
export const INVOICEABLE_STATUSES = Object.freeze([
  ORDER_STATUS.SHIPPED,
  ORDER_STATUS.IN_TRANSIT,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.BUYER_CONFIRMED,
  ORDER_STATUS.COMPLETED,
  ORDER_STATUS.REFUND_REQUESTED,
  ORDER_STATUS.RETURNED,
  ORDER_STATUS.REFUNDED,
  ORDER_STATUS.DISPUTED,
]);

/** Whether this order can have invoices yet, and if not, why — in words a person can read. */
export function availability(order) {
  if (order.status === ORDER_STATUS.CANCELLED) {
    return { available: false, reason: 'This order was cancelled, so no invoice is issued for it.' };
  }
  if (!INVOICEABLE_STATUSES.includes(order.status)) {
    return { available: false, reason: 'The invoice is issued once the order has been shipped.' };
  }
  return { available: true, reason: null };
}

/**
 * The Indian financial year (April to March) a moment falls in, by the date in
 * India — an invoice issued at 1 a.m. IST on 1 April belongs to the new year.
 */
export function financialYearOf(date) {
  const india = new Date(date.getTime() + 330 * 60 * 1000);
  const year = india.getUTCFullYear();
  const start = india.getUTCMonth() >= 3 ? year : year - 1;
  const short = (value) => String(value % 100).padStart(2, '0');
  return `${short(start)}-${short(start + 1)}`;
}

/** INV/25-26/000123 — 16 characters, the GST maximum for an invoice number. */
export function formatInvoiceNumber(financialYear, sequence) {
  return `INV/${financialYear}/${String(sequence).padStart(6, '0')}`;
}

const sum = (values) => values.reduce((total, value) => total + value, 0);

function orderAddress(snapshot) {
  return {
    name: snapshot?.recipientName ?? null,
    line1: snapshot?.line1 ?? null,
    line2: snapshot?.line2 ?? null,
    landmark: snapshot?.landmark ?? null,
    city: snapshot?.city ?? null,
    state: snapshot?.state ?? null,
    country: snapshot?.country ?? null,
    pincode: snapshot?.pincode ?? null,
  };
}

function sellerAddress(address) {
  if (!address || !(address.line1 || address.city || address.pincode)) return null;
  return {
    name: null,
    line1: address.line1 ?? null,
    line2: address.line2 ?? null,
    landmark: null,
    city: address.city ?? null,
    state: address.state ?? null,
    country: address.country ?? null,
    pincode: address.pincode ?? null,
  };
}

/** A billing image as the invoice keeps it: the storage handle and its shape, never a URL. */
function invoiceImage(image) {
  if (!image?.publicId) return null;
  return {
    publicId: image.publicId,
    width: image.width ?? null,
    height: image.height ?? null,
    format: image.format ?? null,
  };
}

/**
 * The seller as this invoice will show them, copied now and never again.
 *
 * Billing & Invoice Details win where the seller has saved them; otherwise
 * the registration's own fields, exactly as before — so a seller who never
 * filled them in gets the same invoice as always. The GSTIN is ALWAYS the
 * registered one: billing details carry none. PAN is never copied.
 */
function sellerSnapshotOf(seller) {
  const billing = seller.billingDetails ?? null;
  return {
    businessName: seller.businessName,
    // Exactly what is on record — a blank GSTIN stays blank, never filled in.
    gstNumber: seller.gstNumber || null,
    businessEmail: billing?.invoiceEmail || seller.businessEmail || null,
    businessPhone: billing?.invoicePhone || seller.businessPhone || null,
    address: sellerAddress(billing?.address?.line1 ? billing.address : seller.address),
    legalBusinessName: billing?.legalBusinessName || null,
    logo: invoiceImage(billing?.logo),
    signatoryName: billing?.authorizedSignatoryName || null,
    signature: invoiceImage(billing?.signature),
  };
}

/** The sellers on an order, in the order their lines appear. */
function sellersOn(order) {
  return [...new Set(order.items.map((item) => String(item.seller)))];
}

/**
 * The invoice for one seller's part of an order, built from the order's frozen
 * lines and the seller as they are at this moment. Money is never recomputed:
 * every figure is copied from the order.
 */
function buildInvoice(order, seller, { financialYear, sequence, issuedAt }) {
  const sellerId = String(seller._id);
  const items = order.items.filter((item) => String(item.seller) === sellerId);
  if (items.length === 0) throw ApiError.notFound('Invoice not found');

  const shared = sellersOn(order).length > 1;
  const lines = items.map((item) => ({
    name: item.name,
    sku: item.sku,
    unit: item.unit ?? null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    lineSubtotal: item.lineSubtotal,
    taxRateBasisPoints: item.taxRateBasisPoints,
    taxAmount: item.taxAmount,
    lineTotal: item.lineTotal,
  }));

  // A sole seller's invoice IS the order: its totals are the order's own. On a
  // shared order the delivery and discount belong to the order as a whole, so
  // this seller's invoice carries only its own lines, and shows the order-level
  // figures separately, for reference.
  const totals = shared
    ? {
        subtotal: sum(lines.map((line) => line.lineSubtotal)),
        taxTotal: sum(lines.map((line) => line.taxAmount)),
        deliveryTotal: null,
        discountTotal: null,
        grandTotal: sum(lines.map((line) => line.lineTotal)),
      }
    : {
        subtotal: order.totals.subtotal,
        taxTotal: order.totals.taxTotal,
        deliveryTotal: order.totals.deliveryTotal ?? 0,
        discountTotal: order.totals.discountTotal ?? 0,
        grandTotal: order.totals.grandTotal,
      };

  return {
    order: order._id,
    orderNumber: order.orderNumber,
    orderPlacedAt: order.placedAt ?? order.createdAt ?? null,
    seller: seller._id,
    customer: order.user,
    channel: order.channel ?? 'B2C',
    invoiceNumber: formatInvoiceNumber(financialYear, sequence),
    financialYear,
    sequence,
    issuedAt,
    sellerSnapshot: sellerSnapshotOf(seller),
    billTo: orderAddress(order.billingAddress ?? order.shippingAddress),
    shipTo: orderAddress(order.shippingAddress),
    lines,
    totals,
    sharedOrder: shared,
    orderLevel: shared
      ? {
          deliveryTotal: order.totals.deliveryTotal ?? 0,
          discountTotal: order.totals.discountTotal ?? 0,
          grandTotal: order.totals.grandTotal,
        }
      : null,
    currency: order.currency ?? 'INR',
    payment: {
      method: order.payment?.method ?? null,
      status: order.paymentStatus ?? null,
    },
  };
}

const ISSUE_ATTEMPTS = 3;

/**
 * The seller's invoice for this order — the existing one, or a new one issued
 * now. The caller has already established the order is visible to them and
 * invoiceable; this only ever adds, never changes, an invoice.
 */
export async function issueForSeller(order, sellerId) {
  const key = { order: order._id, seller: sellerId };

  for (let attempt = 0; attempt < ISSUE_ATTEMPTS; attempt += 1) {
    const existing = await Invoice.findOne(key);
    if (existing) return existing;

    try {
      return await withTransaction(
        async (session) => {
          const already = await Invoice.findOne(key).session(session);
          if (already) return already;

          const seller = await SellerProfile.findById(sellerId).session(session);
          if (!seller) throw ApiError.conflict('The seller on this order no longer exists, so no invoice can be issued.');

          const issuedAt = new Date();
          const financialYear = financialYearOf(issuedAt);
          const counter = await InvoiceCounter.findOneAndUpdate(
            { seller: seller._id, financialYear },
            { $inc: { sequence: 1 } },
            { upsert: true, new: true, session, setDefaultsOnInsert: false },
          );

          const invoice = buildInvoice(order, seller, { financialYear, sequence: counter.sequence, issuedAt });

          /**
           * An invoice that copies the seller's logo or signature also WRITES the
           * seller's profile, in this transaction. Reading it alone is not enough:
           * a logo replaced between that read and this commit would find no
           * invoice using the old file (this one is not committed yet) and delete
           * it. With the write, a concurrent image change either conflicts — and
           * this transaction retries, copying the new image — or waits for this
           * commit, after which it sees the old file is in use and keeps it.
           * No timestamp moves; nothing visible changes.
           */
          if (invoice.sellerSnapshot.logo || invoice.sellerSnapshot.signature) {
            await SellerProfile.updateOne(
              { _id: seller._id },
              { $inc: { 'billingDetails.invoiceImageUses': 1 } },
              { session, timestamps: false },
            );
          }

          const [created] = await Invoice.create([invoice], { session });
          return created;
        },
        { label: 'issue invoice' },
      );
    } catch (error) {
      // Another request issued it (or opened the counter) first. Its invoice is
      // the invoice: read it back rather than making a second.
      if (error?.code === 11000) continue;
      throw error;
    }
  }

  const settled = await Invoice.findOne(key);
  if (settled) return settled;
  throw ApiError.conflict('The invoice could not be issued just now. Please try again.');
}

/** Every seller's invoice for an order the caller may see — issuing any not yet issued. */
async function invoicesFor(order) {
  const state = availability(order);
  if (!state.available) return { ...state, invoices: [] };

  const invoices = [];
  for (const sellerId of sellersOn(order)) {
    invoices.push(await issueForSeller(order, sellerId));
  }
  return { ...state, invoices };
}

async function invoiceUnder(order, invoiceId) {
  const state = availability(order);
  if (!state.available) throw ApiError.notFound('Invoice not found');
  if (!mongoose.isValidObjectId(invoiceId)) throw ApiError.notFound('Invoice not found');

  // Asking for one by id still issues the others first, so the id can only be
  // one this order really has.
  const invoice = await Invoice.findOne({ _id: invoiceId, order: order._id });
  if (!invoice) throw ApiError.notFound('Invoice not found');
  return invoice;
}

/* -------------------------------------------------------------- customer */

export async function listForCustomer(orderId, userId) {
  return invoicesFor(await getForCustomer(orderId, userId));
}

export async function getForCustomerInvoice(orderId, invoiceId, userId) {
  const order = await getForCustomer(orderId, userId);
  await invoicesFor(order);
  return invoiceUnder(order, invoiceId);
}

/* ---------------------------------------------------------------- seller */

/** The calling seller's own invoice on an order — never another seller's. */
export async function getForSellerInvoice(orderId, sellerId) {
  const order = await getForSeller(orderId, sellerId);
  const state = availability(order);
  if (!state.available) return { ...state, invoice: null };
  return { ...state, invoice: await issueForSeller(order, sellerId) };
}

/* ----------------------------------------------------------------- admin */

export async function listForAdmin(orderId) {
  return invoicesFor(await getForAdmin(orderId));
}

export async function getForAdminInvoice(orderId, invoiceId) {
  const order = await getForAdmin(orderId);
  await invoicesFor(order);
  return invoiceUnder(order, invoiceId);
}

/* ------------------------------------------------------------- file links */

/**
 * A short-lived link to an invoice's PDF, for a viewer that cannot send the
 * session's bearer token — a browser tab, or the phone's own PDF viewer.
 *
 * Minted only after the same ownership check as the PDF itself, valid for five
 * minutes, and naming one invoice. It is signed with a key DERIVED from the
 * access-token secret, so it can never be mistaken for, or used as, a session.
 */
export const FILE_LINK_TTL_SECONDS = 300;
const FILE_LINK_AUDIENCE = 'invoice-file';

function fileLinkKey() {
  return crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update('invoice-file-link').digest();
}

export function fileLink(invoice) {
  const token = jwt.sign({ inv: String(invoice._id) }, fileLinkKey(), {
    expiresIn: FILE_LINK_TTL_SECONDS,
    audience: FILE_LINK_AUDIENCE,
  });
  const path = `/invoices/file?token=${encodeURIComponent(token)}`;
  return {
    path,
    downloadPath: `${path}&download=1`,
    expiresAt: new Date(Date.now() + FILE_LINK_TTL_SECONDS * 1000).toISOString(),
  };
}

export async function invoiceForFileToken(token) {
  let payload;
  try {
    payload = jwt.verify(String(token ?? ''), fileLinkKey(), { audience: FILE_LINK_AUDIENCE });
  } catch {
    throw ApiError.unauthorized('This invoice link has expired or is not valid. Open the invoice again from the order.');
  }
  if (!mongoose.isValidObjectId(payload?.inv)) throw ApiError.notFound('Invoice not found');
  const invoice = await Invoice.findById(payload.inv);
  if (!invoice) throw ApiError.notFound('Invoice not found');
  return invoice;
}

export const invoiceService = Object.freeze({
  INVOICEABLE_STATUSES,
  availability,
  financialYearOf,
  formatInvoiceNumber,
  issueForSeller,
  listForCustomer,
  getForCustomerInvoice,
  getForSellerInvoice,
  listForAdmin,
  getForAdminInvoice,
  fileLink,
  invoiceForFileToken,
  FILE_LINK_TTL_SECONDS,
});

export default invoiceService;
