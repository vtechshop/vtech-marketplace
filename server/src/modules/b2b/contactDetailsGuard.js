import ApiError from '../../utils/ApiError.js';
import { HTTP_STATUS, ERROR_CODES } from '../../constants/httpStatus.js';
import { findContactDetails, CONTACT_KIND } from '../../utils/contactDetails.js';

/**
 * ==========================================================================
 *  NO BUYER CONTACT DETAILS IN NEGOTIATION TEXT (Security Fix 5)
 * ==========================================================================
 *
 * Policy: before an RFQ becomes a confirmed order, a supplier must not receive
 * the buyer's email address or phone number through free text. The platform
 * already withholds the buyer's identity (Security Fix 3); this closes the
 * route around it — the buyer typing it in.
 *
 * Applied to the BUYER's text a supplier reads before an order exists:
 *   RFQ requirements, notes, line notes and delivery fields; clarification
 *   answers; counter-offer message, line notes and terms; rejection reasons;
 *   and messages on threads with no order (conversation.service.js).
 *
 * Not applied after an order exists (customer notes, dispute text), where
 * delivery coordination legitimately needs a phone number, nor to text the
 * supplier never sees (the buyer's own withdrawal reason).
 *
 * The detector is deliberately narrow — see utils/contactDetails.js. Part
 * numbers, GSTINs, pincodes, quantities and prices pass; names are not tried.
 */

export const CONTACT_DETAILS_MESSAGE =
  "Personal contact details can't be shared during RFQ negotiation. Remove the email address or phone number and try again. You can share delivery contact details once the order is confirmed.";

/** The buyer fields each route carries, as paths into the validated body. `*` is any array index. */
export const BUYER_NEGOTIATION_FIELDS = Object.freeze({
  createRfq: [
    'requirements',
    'notes',
    'lines.*.notes',
    'delivery.city',
    'delivery.state',
    'delivery.pincode',
    'delivery.country',
    'delivery.incoterms',
  ],
  answerClarification: ['answer'],
  counterQuotation: [
    'message',
    'lines.*.notes',
    'terms.deliveryTerms',
    'terms.paymentTerms',
    'terms.packaging',
    'terms.warranty',
    'terms.notes',
  ],
  rejectQuotation: ['reason'],
  message: ['body'],
});

/** Every [path, value] the pattern reaches in `body`. */
function valuesAt(body, pattern) {
  const out = [];
  const walk = (node, parts, path) => {
    if (parts.length === 0) {
      if (typeof node === 'string') out.push([path.join('.'), node]);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const [head, ...rest] = parts;
    if (head === '*') {
      if (Array.isArray(node)) node.forEach((item, index) => walk(item, rest, [...path, index]));
      return;
    }
    walk(node[head], rest, [...path, head]);
  };
  walk(body, pattern.split('.'), []);
  return out;
}

const KIND_WORD = { [CONTACT_KIND.EMAIL]: 'an email address', [CONTACT_KIND.PHONE]: 'a phone number' };

/** One validation issue per offending field, in the shape `validate` produces. */
export function contactDetailIssues(body, fields) {
  const issues = [];
  for (const pattern of fields) {
    for (const [path, value] of valuesAt(body, pattern)) {
      const [first] = findContactDetails(value);
      if (!first) continue;
      issues.push({
        field: `body.${path}`,
        // The buyer's own text, shown back to the buyer, so a false match on a
        // part number is obvious. Never logged: only `message` is.
        message: `Remove "${first.match}": this looks like ${KIND_WORD[first.kind]}. Contact details can't be shared before an order is confirmed.`,
        code: ERROR_CODES.CONTACT_DETAILS_NOT_ALLOWED,
      });
    }
  }
  return issues;
}

export function contactDetailsError(issues) {
  return new ApiError(HTTP_STATUS.UNPROCESSABLE_ENTITY, CONTACT_DETAILS_MESSAGE, {
    code: ERROR_CODES.CONTACT_DETAILS_NOT_ALLOWED,
    errors: issues,
  });
}

/** Throws 422 CONTACT_DETAILS_NOT_ALLOWED when any field holds a contact detail. */
export function assertNoContactDetails(body, fields) {
  const issues = contactDetailIssues(body, fields);
  if (issues.length > 0) throw contactDetailsError(issues);
}

/** Route middleware, mounted after `validate`: reads the validated body. */
export function rejectContactDetails(fields) {
  return function rejectContactDetailsMiddleware(req, _res, next) {
    const issues = contactDetailIssues(req.validated?.body ?? {}, fields);
    return next(issues.length > 0 ? contactDetailsError(issues) : undefined);
  };
}

export default { rejectContactDetails, assertNoContactDetails, contactDetailIssues, CONTACT_DETAILS_MESSAGE, BUYER_NEGOTIATION_FIELDS };
