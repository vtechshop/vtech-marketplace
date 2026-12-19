import {
  COUNTRY_NAMES,
  DEFAULT_COUNTRY,
  checkCity,
  checkCountry,
  checkPostalCode,
  checkRegion,
  findCountry,
} from '@/lib/fieldRules';
import { toMinor } from '@/lib/money';
import { validateForm } from '@/lib/validateForm';
import { unitLabel } from '../wholesale';

/**
 * The request-for-quotation form's rules — what the page checks before it
 * sends anything. The app's twin is `mobile/src/features/b2b/rfqForm.ts`; the
 * server (`createRfqSchema` and `rfq.service.js#create`) checks all of it again
 * and is the authority.
 *
 * Errors are keyed exactly as the server names them (`lines.0.quantity`,
 * `delivery.pincode`), so a field shows the page's message and the server's in
 * the same place. Every item is sent, in order, so item N is `lines.N`.
 *
 *   REQUIRED  every item has a product (one supplier for the whole request), a
 *             whole quantity within the listing's minimum (and maximum) order;
 *             delivery city, a state from the list and a valid postal code.
 *   OPTIONAL  target unit price, item notes, requirements — checked only when
 *             typed.
 *
 * A plain module rather than a component file, so the page keeps Fast Refresh.
 */

export const MAX_RFQ_LINES = 50;
export const MAX_QUANTITY = 10_000_000;
export const QUANTITY_DIGITS = String(MAX_QUANTITY).length;

let nextKey = 0;

/** A new, empty item. `key` stays with the item through removals. */
export function emptyLine(overrides = {}) {
  nextKey += 1;
  return {
    key: nextKey,
    productId: '',
    product: null,
    sellerId: null,
    quantity: '',
    targetPrice: '',
    notes: '',
    ...overrides,
  };
}

export const emptyDelivery = () => ({ city: '', state: '', pincode: '', country: DEFAULT_COUNTRY });

/** Digits only, never more than fit — typed or pasted. */
export const digitsOnly = (raw, max) =>
  String(raw ?? '')
    .replace(/\D/g, '')
    .slice(0, max);

export const postalLength = (country) => findCountry(country)?.postalLength ?? 6;

/** The supplier of the request: the supplier of the first item with a product. */
export const supplierOf = (lines) => lines.find((line) => line.productId && line.sellerId)?.sellerId ?? null;

/** The product's eligibility for a request, as far as the page can tell. */
export function checkLineProduct(line) {
  if (!line.productId) return 'Choose a product for this item';
  if (line.product?.b2b && !line.product.b2b.rfqEnabled) {
    return 'This product is not accepting quotation requests — choose another';
  }
  return null;
}

/** A whole number of units within the listing's minimum (and maximum) order. */
export function checkQuantity(raw, b2b) {
  const value = String(raw ?? '').trim();
  if (!value) return 'Enter a quantity';
  if (!/^\d+$/.test(value) || Number(value) < 1) return 'Enter a whole number of units.';
  const quantity = Number(value);
  if (quantity > MAX_QUANTITY) return 'Enter at most 10,000,000 units';
  if (b2b?.moq != null && quantity < b2b.moq) return `Minimum order is ${b2b.moq} ${unitLabel(b2b, b2b.moq)}`;
  if (b2b?.maxOrderQuantity != null && quantity > b2b.maxOrderQuantity) {
    return `Maximum order is ${b2b.maxOrderQuantity} ${unitLabel(b2b, b2b.maxOrderQuantity)}`;
  }
  return null;
}

/** Optional. When typed, an amount in rupees with at most two decimals. */
export function checkTargetPrice(raw) {
  if (String(raw ?? '').trim() === '') return null;
  const minor = toMinor(raw);
  return minor === null || minor < 0 ? 'Enter an amount in rupees, such as 90.00.' : null;
}

/**
 * The quantity to keep when an item's product changes: what was typed, raised
 * to the new listing's minimum when it was below it (and lowered to its
 * maximum when above). An empty box stays empty.
 */
export function quantityForProduct(raw, b2b) {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return value;
  const quantity = Number(value);
  if (b2b?.moq != null && quantity < b2b.moq) return String(b2b.moq);
  if (b2b?.maxOrderQuantity != null && quantity > b2b.maxOrderQuantity) return String(b2b.maxOrderQuantity);
  return value;
}

/** One check per field of one item, keyed as the server names them. */
export function lineChecks(line, index) {
  return {
    [`lines.${index}.productId`]: checkLineProduct(line),
    [`lines.${index}.quantity`]: line.productId ? checkQuantity(line.quantity, line.product?.b2b) : null,
    [`lines.${index}.targetUnitPrice`]: checkTargetPrice(line.targetPrice),
  };
}

/** The delivery details, by the shared rules — the country's own states and postal code. */
export function deliveryChecks(delivery) {
  const country = checkCountry(delivery.country);
  return {
    'delivery.city': checkCity(delivery.city, { label: 'Delivery city' }),
    'delivery.state': checkRegion(delivery.state, country.value),
    'delivery.pincode': checkPostalCode(delivery.pincode, country.value ?? DEFAULT_COUNTRY),
    'delivery.country': country,
  };
}

/** The order fields are shown in, for "take me to the first problem". */
export function fieldOrder(lines) {
  return [
    'lines',
    ...lines.flatMap((_, index) => [
      `lines.${index}.productId`,
      `lines.${index}.quantity`,
      `lines.${index}.targetUnitPrice`,
      `lines.${index}.notes`,
    ]),
    'requirements',
    'delivery.city',
    'delivery.state',
    'delivery.pincode',
    'delivery.country',
  ];
}

export const firstInvalid = (errors, lines) => fieldOrder(lines).find((name) => errors[name]) ?? null;

/**
 * Everything checked at once. `errors` holds only what failed; `payload` is
 * what to send when nothing did.
 */
export function validateRfq({ lines, requirements, delivery }) {
  const delivered = deliveryChecks(delivery);
  const { errors, values } = validateForm({
    ...Object.assign({}, ...lines.map(lineChecks)),
    ...delivered,
  });
  if (lines.length === 0) errors.lines = 'Choose at least one product';
  if (Object.keys(errors).length > 0) return { errors, payload: null };

  return {
    errors,
    payload: {
      lines: lines.map((line) => {
        const target = toMinor(line.targetPrice);
        return {
          productId: line.productId,
          quantity: Number(line.quantity.trim()),
          // Converted to paise ONCE, here. Omitted entirely when blank — an
          // empty target is "no opinion", not "zero".
          ...(target !== null && { targetUnitPrice: target }),
          ...(line.notes.trim() && { notes: line.notes.trim() }),
        };
      }),
      ...(requirements.trim() && { requirements: requirements.trim() }),
      delivery: {
        city: values['delivery.city'],
        state: values['delivery.state'],
        pincode: values['delivery.pincode'],
        country: values['delivery.country'],
      },
      submit: true,
    },
  };
}

/** The error a field shows now that its value changed: re-checked only if it was showing one. */
export function recheck(errors, name, check) {
  if (!errors[name]) return errors;
  const next = { ...errors };
  const error = typeof check === 'string' || check === null ? check : check?.error;
  if (error) next[name] = error;
  else delete next[name];
  return next;
}

export { COUNTRY_NAMES };
