import { z } from 'zod';
import { pageParam } from '../../shared/pagination.validation.js';
import { QUOTE_STATUS, QUOTE_STATUS_VALUES } from '../../../constants/status.js';

/**
 * Query validation for the BUYER's quotation list.
 *
 * WHY THIS IS NOT `listQuotationSchema`
 * -------------------------------------
 * That schema is shared with the supplier's own list (`/vendor/b2b/quotations`),
 * where filtering by DRAFT is exactly right: a supplier works on their drafts.
 * Narrowing it would take that away from them.
 *
 * A buyer is a different audience with a different vocabulary. A quotation the
 * supplier has not sent does not exist as far as the buyer is concerned —
 * `getForBuyer` answers 404 for one and the comparison endpoint leaves it out —
 * so DRAFT is not a state the buyer may name. Until this existed the buyer's
 * list took `status` straight from the query string, which is the one place the
 * value reached a filter without anyone asking whether a buyer may ask for it.
 *
 * Built by SUBTRACTION from the shared vocabulary rather than by listing the
 * allowed states: a status added to `QUOTE_STATUS` tomorrow is answerable here
 * the day it exists, and DRAFT stays out without anyone remembering to.
 */

/** Every quotation state a buyer may filter by — that is, all but DRAFT. */
export const BUYER_VISIBLE_QUOTE_STATUS_VALUES = Object.freeze(
  QUOTE_STATUS_VALUES.filter((status) => status !== QUOTE_STATUS.DRAFT),
);

export const listBuyerQuotationSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /**
   * Refused rather than quietly ignored. A buyer asking for DRAFT has asked for
   * something that is not theirs to see, and an empty list would suggest the
   * supplier has no drafts — which is itself an answer about the supplier.
   */
  status: z.enum(BUYER_VISIBLE_QUOTE_STATUS_VALUES).optional(),
  rfqId: z
    .string()
    .regex(/^[0-9a-fA-F]{24}$/, 'Invalid id')
    .optional(),
});
