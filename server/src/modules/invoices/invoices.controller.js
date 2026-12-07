import asyncHandler from '../../utils/asyncHandler.js';
import ApiError from '../../utils/ApiError.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import invoiceService from '../../services/invoice.service.js';
import { renderInvoicePdf } from '../../services/invoicePdf.js';
import { loadInvoiceImages } from '../../services/invoiceImages.js';

/**
 * Invoices for the three people who may see one — the customer who placed the
 * order, the seller whose lines it bills, and an administrator — each through
 * the order lookup that already decides what that person may see. See
 * `invoice.service.js` for when an invoice is issued and how it is numbered.
 */

/** The PDF itself: shown in place, or as a download with the invoice number as its name. */
async function sendPdf(res, invoice, download) {
  const pdf = await renderInvoicePdf(invoice, { images: await loadInvoiceImages(invoice) });
  const filename = `${invoice.invoiceNumber.replace(/\//g, '-')}.pdf`;
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${filename}"`,
    'Content-Length': String(pdf.length),
    // A customer's bill is nobody else's: never kept by a shared cache.
    'Cache-Control': 'private, no-store',
  });
  return res.status(200).end(pdf);
}

const wantsDownload = (req) => req.validated?.query?.download === '1';

/* -------------------------------------------------------------- customer */

/** GET /customer/orders/:orderId/invoices — one per seller on the order, once it has shipped. */
export const listCustomerInvoices = asyncHandler(async (req, res) => {
  const result = await invoiceService.listForCustomer(req.validated.params.orderId, req.auth.userId);
  return sendSuccess(res, {
    message: result.available ? 'Invoices fetched' : 'No invoice yet',
    data: {
      available: result.available,
      reason: result.reason,
      invoices: result.invoices.map((invoice) => invoice.toJSONSafe()),
    },
  });
});

/** GET /customer/orders/:orderId/invoices/:invoiceId/pdf */
export const customerInvoicePdf = asyncHandler(async (req, res) => {
  const { orderId, invoiceId } = req.validated.params;
  const invoice = await invoiceService.getForCustomerInvoice(orderId, invoiceId, req.auth.userId);
  return sendPdf(res, invoice, wantsDownload(req));
});

/** GET /customer/orders/:orderId/invoices/:invoiceId/link — a five-minute link a browser or phone can open. */
export const customerInvoiceLink = asyncHandler(async (req, res) => {
  const { orderId, invoiceId } = req.validated.params;
  const invoice = await invoiceService.getForCustomerInvoice(orderId, invoiceId, req.auth.userId);
  return sendSuccess(res, { message: 'Invoice link created', data: invoiceService.fileLink(invoice) });
});

/* ---------------------------------------------------------------- seller */

/** GET /vendor/b2b/orders/:orderId/invoice — the calling seller's own invoice on this order. */
export const sellerInvoice = asyncHandler(async (req, res) => {
  const result = await invoiceService.getForSellerInvoice(req.validated.params.orderId, req.sellerId);
  return sendSuccess(res, {
    message: result.available ? 'Invoice fetched' : 'No invoice yet',
    data: { available: result.available, reason: result.reason, invoice: result.invoice?.toJSONSafe() ?? null },
  });
});

async function sellersOwnInvoiceOrThrow(req) {
  const result = await invoiceService.getForSellerInvoice(req.validated.params.orderId, req.sellerId);
  if (!result.invoice) throw ApiError.notFound('Invoice not found');
  return result.invoice;
}

/** GET /vendor/b2b/orders/:orderId/invoice/pdf */
export const sellerInvoicePdf = asyncHandler(async (req, res) => {
  return sendPdf(res, await sellersOwnInvoiceOrThrow(req), wantsDownload(req));
});

/** GET /vendor/b2b/orders/:orderId/invoice/link */
export const sellerInvoiceLink = asyncHandler(async (req, res) => {
  const invoice = await sellersOwnInvoiceOrThrow(req);
  return sendSuccess(res, { message: 'Invoice link created', data: invoiceService.fileLink(invoice) });
});

/* ----------------------------------------------------------------- admin */

/** GET /admin/orders/:orderId/invoices */
export const listAdminInvoices = asyncHandler(async (req, res) => {
  const result = await invoiceService.listForAdmin(req.validated.params.orderId);
  return sendSuccess(res, {
    message: result.available ? 'Invoices fetched' : 'No invoice yet',
    data: {
      available: result.available,
      reason: result.reason,
      invoices: result.invoices.map((invoice) => invoice.toJSONSafe()),
    },
  });
});

/** GET /admin/orders/:orderId/invoices/:invoiceId/pdf */
export const adminInvoicePdf = asyncHandler(async (req, res) => {
  const { orderId, invoiceId } = req.validated.params;
  return sendPdf(res, await invoiceService.getForAdminInvoice(orderId, invoiceId), wantsDownload(req));
});

/** GET /admin/orders/:orderId/invoices/:invoiceId/link */
export const adminInvoiceLink = asyncHandler(async (req, res) => {
  const { orderId, invoiceId } = req.validated.params;
  const invoice = await invoiceService.getForAdminInvoice(orderId, invoiceId);
  return sendSuccess(res, { message: 'Invoice link created', data: invoiceService.fileLink(invoice) });
});

/* ------------------------------------------------------------ file links */

/** GET /invoices/file?token=… — the PDF behind a link minted by one of the `…/link` routes above. */
export const invoiceFile = asyncHandler(async (req, res) => {
  const invoice = await invoiceService.invoiceForFileToken(req.validated.query.token);
  return sendPdf(res, invoice, req.validated.query.download === '1');
});
