import PDFDocument from 'pdfkit';
import { inspectEmbeddableImage } from '../utils/embeddableImage.js';

/**
 * ==========================================================================
 *  THE INVOICE AS A PDF
 * ==========================================================================
 *
 * Drawn from the stored invoice and nothing else — no order, product or seller
 * is read here — so the same invoice always renders the same document, however
 * the seller, product or price has changed since. The document's creation date
 * is the invoice's issue date for the same reason.
 *
 * Only what the platform records is shown. There is no HSN, CGST/SGST/IGST,
 * place of supply or reverse-charge column because none of those exists in the
 * data, and the title is "INVOICE" rather than "TAX INVOICE" for that reason.
 * An absent seller detail (no GSTIN, no address) is left out, never filled in.
 *
 * The seller's logo and signature, when the invoice has them, are handed in as
 * bytes (`invoiceImages.js` fetches them); one that is missing or cannot be
 * drawn is simply left out. PAN is never printed.
 *
 * The standard PDF fonts have no rupee glyph, so amounts read "Rs." — the same
 * figures, in a form every PDF viewer can show.
 */

const PAGE = { size: 'A4', margin: 40 };
const COLOR = { ink: '#121e1f', soft: '#364244', muted: '#5a6667', line: '#dee4e4', band: '#f5f8f8', brand: '#00716c' };

export function rupees(minor) {
  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${negative ? '-' : ''}Rs. ${whole.toLocaleString('en-IN')}.${fraction}`;
}

export function percent(basisPoints) {
  const value = basisPoints / 100;
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, '')}%`;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function belowHundred(n) {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

function belowThousand(n) {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : '', rest ? belowHundred(rest) : ''].filter(Boolean).join(' ');
}

/** 125050 paise -> "Rupees One Thousand Two Hundred Fifty and Fifty Paise Only" (Indian grouping). */
export function amountInWords(minor) {
  let rupeesPart = Math.floor(Math.abs(minor) / 100);
  const paise = Math.abs(minor) % 100;
  const parts = [];
  for (const [size, label] of [[10_000_000, 'Crore'], [100_000, 'Lakh'], [1000, 'Thousand']]) {
    const count = Math.floor(rupeesPart / size);
    if (count) parts.push(`${count >= 100 ? belowThousand(count) : belowHundred(count)} ${label}`);
    rupeesPart %= size;
  }
  if (rupeesPart) parts.push(belowThousand(rupeesPart));
  const words = parts.length ? parts.join(' ') : 'Zero';
  return `Rupees ${words}${paise ? ` and ${belowHundred(paise)} Paise` : ''} Only`;
}

const humanise = (value) =>
  value ? String(value).toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : null;

const PAYMENT_METHODS = { UPI: 'UPI', CARD: 'Card', NETBANKING: 'Net banking', WALLET: 'Wallet', COD: 'Cash on delivery' };

function dateText(value) {
  if (!value) return null;
  return new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

function addressLines(address) {
  if (!address) return [];
  const cityLine = [address.city, address.state].filter(Boolean).join(', ');
  return [
    address.line1,
    address.line2,
    address.landmark,
    [cityLine, address.pincode].filter(Boolean).join(' - '),
    address.country,
  ].filter(Boolean);
}

/**
 * Draw an image, or leave it out if it cannot be drawn. Never fails the invoice.
 * A buffer that is not a whole, well-formed PNG or JPEG is not handed to the
 * PDF library at all: a malformed one can hold it for seconds before failing.
 */
function embed(doc, buffer, x, y, options) {
  if (!buffer || !inspectEmbeddableImage(buffer)) return false;
  try {
    doc.image(buffer, x, y, options);
    return true;
  } catch {
    return false;
  }
}

const LOGO_BOX = [150, 48];
const SIGNATURE_BOX = { width: 200, image: [160, 48] };

/**
 * The PDF bytes for one stored invoice.
 *
 * `images` are the logo and signature bytes, either of which may be absent.
 */
export function renderInvoicePdf(invoice, { images = {} } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: PAGE.size,
      margin: PAGE.margin,
      bufferPages: true,
      info: {
        Title: `Invoice ${invoice.invoiceNumber}`,
        Author: invoice.sellerSnapshot.businessName,
        Subject: `Order ${invoice.orderNumber}`,
        CreationDate: new Date(invoice.issuedAt),
        ModDate: new Date(invoice.issuedAt),
      },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    try {
      draw(doc, invoice, images);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

function draw(doc, invoice, images = {}) {
  const left = PAGE.margin;
  const right = doc.page.width - PAGE.margin;
  const width = right - left;
  const seller = invoice.sellerSnapshot;
  const sellerWidth = width * 0.52;

  /* ---------------- header: the seller, and the invoice's own facts */
  let sellerTop = PAGE.margin;
  if (embed(doc, images.logo, left, sellerTop, { fit: LOGO_BOX })) sellerTop += LOGO_BOX[1] + 8;
  // The legal name from the seller's billing details, when they gave one.
  const sellerName = seller.legalBusinessName || seller.businessName;
  doc.fillColor(COLOR.ink).font('Helvetica-Bold').fontSize(16).text(sellerName, left, sellerTop, { width: sellerWidth });
  doc.font('Helvetica').fontSize(9).fillColor(COLOR.soft);
  if (
    seller.legalBusinessName &&
    seller.businessName &&
    seller.legalBusinessName.trim().toLowerCase() !== seller.businessName.trim().toLowerCase()
  ) {
    doc.text(`Trading as ${seller.businessName}`, { width: sellerWidth });
  }
  for (const line of addressLines(seller.address)) doc.text(line, { width: sellerWidth });
  if (seller.gstNumber) doc.font('Helvetica-Bold').text(`GSTIN: ${seller.gstNumber}`, { width: sellerWidth }).font('Helvetica');
  if (seller.businessPhone) doc.text(`Phone: ${seller.businessPhone}`, { width: sellerWidth });
  if (seller.businessEmail) doc.text(`Email: ${seller.businessEmail}`, { width: sellerWidth });
  const sellerBottom = doc.y;

  const factsLeft = left + width * 0.55;
  const factsWidth = right - factsLeft;
  doc.font('Helvetica-Bold').fontSize(20).fillColor(COLOR.brand).text('INVOICE', factsLeft, PAGE.margin, { width: factsWidth, align: 'right' });
  doc.moveDown(0.3);
  const facts = [
    ['Invoice no.', invoice.invoiceNumber],
    ['Invoice date', dateText(invoice.issuedAt)],
    ['Order no.', invoice.orderNumber],
    ['Order date', dateText(invoice.orderPlacedAt)],
    ['Payment', [PAYMENT_METHODS[invoice.payment?.method] ?? humanise(invoice.payment?.method), humanise(invoice.payment?.status)].filter(Boolean).join(' · ') || null],
  ].filter(([, value]) => value);
  doc.fontSize(9);
  for (const [label, value] of facts) {
    const y = doc.y;
    doc.font('Helvetica').fillColor(COLOR.muted).text(label, factsLeft, y, { width: factsWidth * 0.42 });
    doc.font('Helvetica-Bold').fillColor(COLOR.ink).text(value, factsLeft + factsWidth * 0.42, y, { width: factsWidth * 0.58, align: 'right' });
  }

  let y = Math.max(sellerBottom, doc.y) + 14;
  doc.moveTo(left, y).lineTo(right, y).lineWidth(0.8).strokeColor(COLOR.line).stroke();
  y += 10;

  /* ---------------- bill to / ship to */
  const half = (width - 20) / 2;
  const party = (title, address, x) => {
    doc.font('Helvetica-Bold').fontSize(8).fillColor(COLOR.muted).text(title.toUpperCase(), x, y, { width: half, characterSpacing: 0.5 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(COLOR.ink).text(address?.name ?? '', x, doc.y + 2, { width: half });
    doc.font('Helvetica').fontSize(9).fillColor(COLOR.soft);
    for (const line of addressLines(address)) doc.text(line, x, doc.y, { width: half });
    return doc.y;
  };
  const billBottom = party('Bill to', invoice.billTo, left);
  const shipBottom = party('Ship to', invoice.shipTo, left + half + 20);
  y = Math.max(billBottom, shipBottom) + 16;

  /* ---------------- items */
  const columns = [
    { key: 'n', label: '#', width: 22, align: 'left' },
    { key: 'item', label: 'Item', width: 0, align: 'left' },
    { key: 'qty', label: 'Qty', width: 36, align: 'right' },
    { key: 'unit', label: 'Unit price', width: 68, align: 'right' },
    { key: 'taxable', label: 'Taxable value', width: 74, align: 'right' },
    { key: 'rate', label: 'Tax rate', width: 44, align: 'right' },
    { key: 'tax', label: 'Tax', width: 62, align: 'right' },
    { key: 'total', label: 'Amount', width: 74, align: 'right' },
  ];
  columns[1].width = width - columns.reduce((total, column) => total + column.width, 0);
  const pad = 5;

  const header = () => {
    doc.rect(left, y, width, 20).fill(COLOR.band);
    let x = left;
    doc.font('Helvetica-Bold').fontSize(8).fillColor(COLOR.soft);
    for (const column of columns) {
      doc.text(column.label, x + pad, y + 6, { width: column.width - pad * 2, align: column.align });
      x += column.width;
    }
    y += 20;
  };
  header();

  invoice.lines.forEach((line, index) => {
    const itemWidth = columns[1].width - pad * 2;
    doc.font('Helvetica').fontSize(9);
    const nameHeight = doc.heightOfString(line.name, { width: itemWidth });
    const rowHeight = Math.max(nameHeight + 14, 22) + 8;
    if (y + rowHeight > doc.page.height - PAGE.margin - 60) {
      doc.addPage();
      y = PAGE.margin;
      header();
    }

    const cells = {
      n: String(index + 1),
      qty: `${line.quantity}${line.unit ? ` ${line.unit}` : ''}`,
      unit: rupees(line.unitPrice),
      taxable: rupees(line.lineSubtotal),
      rate: percent(line.taxRateBasisPoints),
      tax: rupees(line.taxAmount),
      total: rupees(line.lineTotal),
    };
    let x = left;
    for (const column of columns) {
      if (column.key === 'item') {
        doc.font('Helvetica-Bold').fontSize(9).fillColor(COLOR.ink).text(line.name, x + pad, y + 6, { width: itemWidth });
        doc.font('Helvetica').fontSize(8).fillColor(COLOR.muted).text(`SKU: ${line.sku}`, x + pad, doc.y + 1, { width: itemWidth });
      } else {
        doc.font('Helvetica').fontSize(9).fillColor(COLOR.ink).text(cells[column.key], x + pad, y + 6, { width: column.width - pad * 2, align: column.align });
      }
      x += column.width;
    }
    y += rowHeight;
    doc.moveTo(left, y).lineTo(right, y).lineWidth(0.5).strokeColor(COLOR.line).stroke();
  });

  /* ---------------- totals */
  const totals = invoice.totals;
  const rows = [['Taxable value', rupees(totals.subtotal)], ['Tax', rupees(totals.taxTotal)]];
  if (totals.discountTotal !== null && totals.discountTotal !== undefined && totals.discountTotal > 0) {
    rows.push(['Discount', `-${rupees(totals.discountTotal)}`]);
  }
  if (totals.deliveryTotal !== null && totals.deliveryTotal !== undefined) {
    rows.push(['Delivery', rupees(totals.deliveryTotal)]);
  }

  const boxWidth = 230;
  const boxLeft = right - boxWidth;
  const needed = rows.length * 16 + 60 + (invoice.sharedOrder ? 70 : 0);
  if (y + needed > doc.page.height - PAGE.margin) {
    doc.addPage();
    y = PAGE.margin;
  }
  y += 10;
  doc.fontSize(9);
  for (const [label, value] of rows) {
    doc.font('Helvetica').fillColor(COLOR.soft).text(label, boxLeft, y, { width: boxWidth * 0.5 });
    doc.font('Helvetica').fillColor(COLOR.ink).text(value, boxLeft + boxWidth * 0.5, y, { width: boxWidth * 0.5, align: 'right' });
    y += 16;
  }
  doc.rect(boxLeft, y, boxWidth, 24).fill(COLOR.band);
  doc.font('Helvetica-Bold').fontSize(11).fillColor(COLOR.ink)
    .text(invoice.sharedOrder ? 'Total (this seller)' : 'Grand total', boxLeft + 6, y + 7, { width: boxWidth * 0.55 })
    .text(rupees(totals.grandTotal), boxLeft + boxWidth * 0.45, y + 7, { width: boxWidth * 0.55 - 6, align: 'right' });
  y += 32;

  doc.font('Helvetica').fontSize(8.5).fillColor(COLOR.soft)
    .text(`Amount in words: ${amountInWords(totals.grandTotal)}`, left, y, { width });
  y = doc.y + 8;

  if (invoice.sharedOrder && invoice.orderLevel) {
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(COLOR.ink).text('This order includes items from other sellers.', left, y, { width });
    const level = invoice.orderLevel;
    const shared = level.discountTotal > 0
      ? `The order's delivery charge (${rupees(level.deliveryTotal)}) and discount (${rupees(level.discountTotal)}) apply to the order as a whole and are not attributed to a single seller.`
      : `The order's delivery charge (${rupees(level.deliveryTotal)}) applies to the order as a whole and is not attributed to a single seller.`;
    doc.font('Helvetica').fontSize(8.5).fillColor(COLOR.soft).text(
      `This invoice covers only the items above. ${shared} Order total: ${rupees(level.grandTotal)}.`,
      left,
      doc.y + 2,
      { width },
    );
  }

  /* ---------------- the seller's authorised signatory */
  drawSignatory(doc, invoice, images.signature, { right });

  /* ---------------- footer on every page */
  const range = doc.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page += 1) {
    doc.switchToPage(page);
    // Below the bottom margin on purpose; lift the margin so this does not start a new page.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const footerY = doc.page.height - PAGE.margin + 12;
    doc.font('Helvetica').fontSize(7.5).fillColor(COLOR.muted).text(
      `${invoice.invoiceNumber} · Page ${page - range.start + 1} of ${range.count}`,
      left,
      footerY,
      { width, align: 'center', lineBreak: false },
    );
    doc.page.margins.bottom = bottomMargin;
  }
}

/**
 * "For <seller> / signature / Authorised signatory: <name>", bottom right —
 * only when the invoice has a signatory name or a signature that could be
 * drawn. Nothing is printed for a seller who set neither.
 */
function drawSignatory(doc, invoice, signature, { right }) {
  const seller = invoice.sellerSnapshot;
  if (!signature && !seller.signatoryName) return;

  const boxLeft = right - SIGNATURE_BOX.width;
  let y = doc.y + 24;
  if (y + 110 > doc.page.height - PAGE.margin) {
    doc.addPage();
    y = PAGE.margin;
  }

  doc.font('Helvetica-Bold').fontSize(9).fillColor(COLOR.ink)
    .text(`For ${seller.legalBusinessName || seller.businessName}`, boxLeft, y, { width: SIGNATURE_BOX.width, align: 'right' });
  y = doc.y + 6;

  const imageLeft = right - SIGNATURE_BOX.image[0];
  y += embed(doc, signature, imageLeft, y, { fit: SIGNATURE_BOX.image, align: 'right', valign: 'bottom' })
    ? SIGNATURE_BOX.image[1] + 4
    : 30;

  doc.moveTo(boxLeft + 40, y).lineTo(right, y).lineWidth(0.6).strokeColor(COLOR.line).stroke();
  doc.font('Helvetica').fontSize(8.5).fillColor(COLOR.soft)
    .text('Authorised signatory', boxLeft, y + 4, { width: SIGNATURE_BOX.width, align: 'right' });
  if (seller.signatoryName) {
    doc.font('Helvetica-Bold').fontSize(9).fillColor(COLOR.ink)
      .text(seller.signatoryName, boxLeft, doc.y + 1, { width: SIGNATURE_BOX.width, align: 'right' });
  }
}

export default renderInvoicePdf;
