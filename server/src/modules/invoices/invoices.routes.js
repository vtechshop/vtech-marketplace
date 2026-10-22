import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { fileQuerySchema } from './invoices.validation.js';
import * as invoices from './invoices.controller.js';

/**
 * The one invoice route that takes no session: the PDF behind a five-minute
 * link. The link itself is the credential — minted only by the authenticated
 * `…/link` routes after the same ownership check as the PDF, naming exactly one
 * invoice, and signed with a key no session token is signed with.
 *
 * It exists so a viewer that cannot attach the session's bearer token — a new
 * browser tab, the phone's own PDF viewer — can still open the invoice.
 */
const router = Router();

router.get('/file', validate({ query: fileQuerySchema }), invoices.invoiceFile);

export default router;
