import {
  COUNTRY_NAMES,
  DEFAULT_COUNTRY,
  checkCity,
  checkCountry,
  checkPostalCode,
  checkRegion,
  findCountry,
} from '../../lib/fieldRules';
import { validateForm } from '../../lib/validateForm';
import { toMinor, unitLabel } from './display';
import type { WholesaleProduct, WholesaleTerms } from './types';
import type { CreateRfqInput } from './useB2B';

/**
 * The request-for-quotation form's rules — the app's twin of the website's
 * `client/src/features/b2b/rfq/rfqForm.js`, same messages, same keys. The
 * server (`createRfqSchema`, `rfq.service.js#create`) checks all of it again and
 * is the authority.
 *
 * Errors are keyed exactly as the server names them (`lines.0.quantity`,
 * `delivery.pincode`), so a field shows the app's message and the server's in
 * the same place. Every item is sent, in order, so item N is `lines.N`.
 *
 *   REQUIRED  every item has a product (one supplier for the whole request), a
 *             whole quantity within the listing's minimum (and maximum) order;
 *             delivery city, a state from the list and a valid postal code.
 *   OPTIONAL  target unit price, item notes, requirements — checked only when
 *             typed.
 */

export const MAX_RFQ_LINES = 50;
export const MAX_QUANTITY = 10_000_000;
export const QUANTITY_DIGITS = String(MAX_QUANTITY).length;

export interface RfqLine {
  /** Stable across removals, so an item keeps its own inputs. */
  key: number;
  productId: string;
  product: WholesaleProduct | null;
  sellerId: string | null;
  quantity: string;
  targetPrice: string;
  notes: string;
}

export interface RfqDelivery {
  city: string;
  state: string;
  pincode: string;
  country: string;
}

export type RfqErrors = Record<string, string>;

export const emptyLine = (key: number, overrides: Partial<RfqLine> = {}): RfqLine => ({
  key,
  productId: '',
  product: null,
  sellerId: null,
  quantity: '',
  targetPrice: '',
  notes: '',
  ...overrides,
});

export const emptyDelivery = (): RfqDelivery => ({ city: '', state: '', pincode: '', country: DEFAULT_COUNTRY });

/** Digits only, never more than fit — typed or pasted. */
export const digitsOnly = (raw: string | null | undefined, max: number) =>
  String(raw ?? '')
    .replace(/\D/g, '')
    .slice(0, max);

export const postalLength = (country: string) => findCountry(country)?.postalLength ?? 6;

/** The supplier of the request: the supplier of the first item with a product. */
export const supplierOf = (lines: RfqLine[]) =>
  lines.find((line) => line.productId && line.sellerId)?.sellerId ?? null;

/** The product's eligibility for a request, as far as the app can tell. */
export function checkLineProduct(line: Pick<RfqLine, 'productId' | 'product'>): string | null {
  if (!line.productId) return 'Choose a product for this item';
  if (line.product?.b2b && !line.product.b2b.rfqEnabled) {
    return 'This product is not accepting quotation requests — choose another';
  }
  return null;
}

/** A whole number of units within the listing's minimum (and maximum) order. */
export function checkQuantity(raw: string, b2b: WholesaleTerms | null | undefined): string | null {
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
export function checkTargetPrice(raw: string): string | null {
  if (String(raw ?? '').trim() === '') return null;
  const minor = toMinor(raw);
  return minor === null || minor < 0 ? 'Enter an amount in rupees, such as 90.00.' : null;
}

/**
 * The quantity to keep when an item's product changes: what was typed, raised
 * to the new listing's minimum when it was below it (and lowered to its
 * maximum when above). An empty box stays empty.
 */
export function quantityForProduct(raw: string, b2b: WholesaleTerms | null | undefined): string {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return value;
  const quantity = Number(value);
  if (b2b?.moq != null && quantity < b2b.moq) return String(b2b.moq);
  if (b2b?.maxOrderQuantity != null && quantity > b2b.maxOrderQuantity) return String(b2b.maxOrderQuantity);
  return value;
}

/** One check per field of one item, keyed as the server names them. */
export function lineChecks(line: RfqLine, index: number): Record<string, string | null> {
  return {
    [`lines.${index}.productId`]: checkLineProduct(line),
    [`lines.${index}.quantity`]: line.productId ? checkQuantity(line.quantity, line.product?.b2b) : null,
    [`lines.${index}.targetUnitPrice`]: checkTargetPrice(line.targetPrice),
  };
}

/** The delivery details, by the shared rules — the country's own states and postal code. */
export function deliveryChecks(delivery: RfqDelivery) {
  const country = checkCountry(delivery.country);
  return {
    'delivery.city': checkCity(delivery.city, { label: 'Delivery city' }),
    'delivery.state': checkRegion(delivery.state, country.value),
    'delivery.pincode': checkPostalCode(delivery.pincode, country.value ?? DEFAULT_COUNTRY),
    'delivery.country': country,
  } as Record<string, { value: string | null; error: string | null }>;
}

/** The order fields are shown in, for "take me to the first problem". */
export function fieldOrder(lines: RfqLine[]): string[] {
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

export const firstInvalid = (errors: RfqErrors, lines: RfqLine[]) =>
  fieldOrder(lines).find((name) => errors[name]) ?? null;

/**
 * Everything checked at once. `errors` holds only what failed; `payload` is
 * what to send when nothing did.
 */
export function validateRfq({
  lines,
  requirements,
  delivery,
}: {
  lines: RfqLine[];
  requirements: string;
  delivery: RfqDelivery;
}): { errors: RfqErrors; payload: CreateRfqInput | null } {
  const { errors, values } = validateForm({
    ...Object.assign({}, ...lines.map(lineChecks)),
    ...deliveryChecks(delivery),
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
          ...(target !== null ? { targetUnitPrice: target } : {}),
          ...(line.notes.trim() ? { notes: line.notes.trim() } : {}),
        };
      }),
      ...(requirements.trim() ? { requirements: requirements.trim() } : {}),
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
export function recheck(
  errors: RfqErrors,
  name: string,
  check: string | null | { error: string | null } | undefined,
): RfqErrors {
  if (!errors[name]) return errors;
  const next = { ...errors };
  const error = typeof check === 'string' || check == null ? check : check.error;
  if (error) next[name] = error;
  else delete next[name];
  return next;
}

/** Items are keyed by position on the server; errors on later items move up with them. */
export function reindexErrors(errors: RfqErrors, removed: number): RfqErrors {
  return Object.fromEntries(
    Object.entries(errors).flatMap(([name, message]) => {
      const match = /^lines\.(\d+)\.(.+)$/.exec(name);
      if (!match) return [[name, message]];
      const index = Number(match[1]);
      if (index === removed) return [];
      return [[index > removed ? `lines.${index - 1}.${match[2]}` : name, message]];
    }),
  );
}

export { COUNTRY_NAMES };
