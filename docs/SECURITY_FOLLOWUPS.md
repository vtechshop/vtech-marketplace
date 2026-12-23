# Security follow-ups

Findings from the privacy and isolation audit, and what has happened to each.

## Status of the audit's deferred findings

| # | Finding | Status |
|---|---|---|
| 1 | **Seller view of a shared order** showed the whole basket's totals, the full timeline with notes, and refund and dispute details. | **Fixed in Security Fix 4.** `Order.toSellerJSON` is now an allow-list. On a shared order, `totals` is the seller's own lines (`scope: 'SELLER'`, with delivery and discount `null`), timeline notes are `null`, and the refund fields and dispute id are `null`. Single-seller orders are unchanged. |
| 2 | **Invoice token in request logs** (`GET /invoices/file?token=…`). | **Fixed in Security Fix 4.** The access log, request context, error handler and route-not-found message all use `observability/safeUrl.js`. It blanks the value of any query parameter whose name is secret or personal. |
| 3 | **Inventory ownership checked after the record was created** (`getInventory`). | **Fixed in Security Fix 4.** `inventoryService.ensureForSeller` checks the product is the seller's before anything is written. A foreign product and a missing one get the same 404. |
| 4 | **Service functions callable without an owner.** | **Fixed in Security Fix 4** for the audited services: payout read and list, payout destination read and save, campaign pause/resume/end, dispute reads and evidence links, and shipment lists. With no owner they now refuse instead of dropping the owner filter. **Security Fix 5** pins the rest (RFQ, quotation, conversation, order and inventory reads) with a table-driven test; see below. |
| 5 | **Admin reads of personal data are not audited.** | **Fixed in Security Fix 5.** See "Admin access audit". |
| 6 | **Email and phone numbers in logs.** | **Fixed in Security Fix 4**, by key name. **Security Fix 5** extends it to values inside free text, including phone numbers in error messages, and to telemetry. |
| 7 | **Buyer contact details in negotiation text.** | **Fixed in Security Fix 5.** See "Buyer free text". |
| 8 | **Telemetry adapters received the raw Error.** | **Fixed in Security Fix 5.** See "Telemetry". |
| 9 | **Unused signed-URL fallback could mint a permanent private link.** | **Fixed in Security Fix 5.** See "Signed URLs". |

## Admin access audit (Security Fix 5)

An administrator's read of personal data writes an append-only `AuditLog` row:

- **When:** before the response leaves the server. The response is held until the row is stored.
- **If the row cannot be stored:** the administrator gets a 503 and the data is not sent.
- **Refused or failed reads** (401, 403, 404, 422) write nothing, because nothing was disclosed.

The code is `middleware/auditAccess.js`, and the list of audited routes is `modules/admin/adminAccessAudit.js`.

**What the row holds:**

- the actor, actor roles, request id, IP and user agent (as every audit row does);
- the action: `ADMIN_PERSONAL_DATA_VIEWED`, or `ADMIN_PRIVATE_DOCUMENT_ACCESSED` when a private file or a link to one is handed out;
- the resource type and id;
- an `access` block containing:
  - `scope`: `RECORD`, `LIST` or `DOCUMENT`;
  - `categories`;
  - the `permission` the route demands;
  - the route pattern and method;
  - `subjectUser` / `subjectSeller`;
  - `documentIds`;
  - `resultCount`;
  - list filter **names**.

**What it never holds:** the response body. That rules out emails, phone numbers, PAN, GSTIN, bank fields, addresses, signed URLs, invoice tokens and search text. `access` is a typed sub-schema with `strict: 'throw'`, so an undeclared field is refused.

The admin audit explorer (`GET /admin/audit`) returns the `access` block. No new screen was added.

| Route | Scope | Categories | Permission |
|---|---|---|---|
| `GET /admin/users`, `GET /users` | LIST | account profile, contact details | `user:read:any` |
| `GET /admin/users/:userId`, `GET /users/:userId` (not one's own) | RECORD | account profile, contact details | `user:read:any` |
| `GET /admin/sellers` | LIST | contact details, tax identity, address | `seller:read:any` |
| `GET /admin/sellers/verifications/:id` | DOCUMENT | KYC documents, tax identity, contact, address | `seller:approve` |
| `GET /admin/sellers/:sellerId/billing` | DOCUMENT | contact, address, tax identity, signature image | `seller:read:any` |
| `GET /admin/orders`, `GET /admin/orders/:orderId` | LIST / RECORD | postal address | `order:read:any` |
| `GET /admin/orders/:orderId/invoices/:invoiceId/pdf` and `/link` | DOCUMENT | invoice document, address, tax identity | `order:read:any` |
| `GET /admin/disputes/:disputeId` | RECORD | dispute record | `dispute:manage` |
| `GET /admin/affiliates/:affiliateId` | RECORD | account profile, earnings | `affiliate:read:any` |
| `GET /admin/payouts`, `GET /admin/affiliates/payouts`, `GET /admin/payouts/:payoutId` | LIST / RECORD | bank details, earnings | `payout:read:any` |
| `GET /admin/notifications-admin/:id` | RECORD | notification content and destination | `notification:read:any` |
| `GET /admin/notification-deliveries` | LIST | notification destination (masked) | `notification:read:any` |
| `GET /admin/notification-preferences/:userId` | RECORD | notification settings | `notification:read:any` |

**Not audited, deliberately:**

- catalogue, product, banner, ad, space and settings reads;
- the KYC queue, which shows business name and GSTIN only;
- dispute, invoice, affiliate and notification **lists**;
- the audit explorer itself, whose rows are already value-free.

**Known gaps:**

- ~~`GET /admin/sellers` returns every seller's unmasked PAN.~~ **Fixed (SaaS S1):** the list now masks it (`ABCDE****F`), as the billing view already did. The verification round a reviewer opens still shows the full PAN to compare with the uploaded card, and the seller's own profile is unchanged.
- Each list page writes one row. There is no aggregation yet.
- No index was added for "who viewed this person", so `access.subjectUser` queries scan by `createdAt`. Add an index in a reviewed migration if needed.

## Buyer free text (Security Fix 5)

**Policy:** before an RFQ becomes a confirmed order, a supplier must not receive a buyer's email address or phone number through free text.

**Enforced on the server** for buyer text a supplier reads before an order exists. The guard is `modules/b2b/contactDetailsGuard.js` and the patterns are in `utils/contactDetails.js`.

| Field | Route |
|---|---|
| RFQ `requirements`, `notes`, line `notes`, `delivery.city/state/pincode/country/incoterms` | `POST /customer/b2b/rfqs` (draft or sent) |
| Clarification `answer` | `POST /customer/b2b/rfqs/:id/clarifications/answer` |
| Counter-offer `message`, line `notes`, `terms.deliveryTerms/paymentTerms/packaging/warranty/notes` | `POST /customer/b2b/quotations/:id/counter` |
| Rejection `reason` (reaches the supplier, the notification and the email) | `POST /customer/b2b/quotations/:id/reject` |
| Message `body` from the buyer, on a thread whose buyer–supplier pair has no converted quotation | `POST /customer/b2b/conversations/:id/messages` |

**A refusal is a 422** with `code: CONTACT_DETAILS_NOT_ALLOWED`:

- the message says contact details can't be shared during RFQ negotiation;
- `errors[]` names each field and quotes the matched text back to the buyer, so a false match on a part number is obvious;
- nothing is written.

**What is matched:**

- an email address;
- an Indian mobile number: 10 digits starting 6–9, optionally prefixed `+91`, `91`, `0091` or `0`, written as `98765 43210`, `987 654 3210`, `9876 543 210` or unbroken.

A match is skipped when the number is glued to letters, digits, `/`, `_`, `.` or `-`. That is what lets `SKU-9876543210`, `PN9876543210A`, `6205-2RS`, GSTINs, pincodes, HSN codes, decimals and quantity lists through. **Names are not attempted.**

**Not restricted:**

- text the supplier never sees, such as the buyer's withdrawal reason;
- anything once an order exists: messages after conversion, the order `customerNote`, and dispute text, where delivery coordination legitimately needs a phone number;
- supplier-written text.

**Clients:**

- **Web and mobile** show the same warning above each affected text box: RFQ create (both sections), clarification answer, counter-offer message, reject reason and the buyer's conversation box.
- **On refusal,** both show the server's message, list the matched text, and keep the buyer's draft. The mobile app also puts each reason under its own input.

**Residual risk:**

- A standalone 10-digit number starting 6–9 (`qty 7654321098`) is treated as a phone number. The buyer is told exactly what matched.
- Deliberately disguised details ("nine eight seven…", "name at domain dot com") are not caught.
- Existing stored text is unchanged.

## Telemetry (Security Fix 5)

The only adapters are noop (the default), console and memory (tests only). No vendor SDK is installed. Every adapter now receives:

- `message`, scrubbed;
- `context`, redacted by key and scrubbed by value, through nested objects and arrays;
- `error`: a new Error from `sanitiseError`, never the thrown object. It keeps the same name and stack frames, but the message, stack text, cause chain and `AggregateError.errors` are scrubbed, and other own fields are redacted into `details`.

A throwing adapter is swallowed; the request it was reporting on still completes. See `docs/OBSERVABILITY.md` §5.

**Not caught:** an opaque secret under an innocuous key that matches none of the value patterns.

## Signed URLs (Security Fix 5)

**What was wrong.** `config/storage.js` `signPrivateUrl` had a second branch for an SDK without `private_download_url`. It built `cloudinary.url(..., { sign_url: true, expires_at })`, which is signed but **never expires**, because `expires_at` is not a delivery-URL option. The installed SDK never took that branch.

**What happens now:**

- The fallback is gone. Without the expiring signer, signing throws a 503 and no link is minted.
- A URL that comes back without an `expires_at` is refused too.
- `ttlSeconds` must be a whole number from 1 to 900; callers use 60 and 300.

Ownership checks before signing are unchanged: seller documents, admin KYC review, chat attachments, dispute evidence, and the seller signature preview.

## Ownership, defence in depth (Security Fix 5)

`tests/integration/securityFix5.api.test.js` calls every owner-scoped read and write in three ways:

- with no owner (`undefined`, `null`, `''`);
- with a foreign seller;
- with a foreign buyer.

It covers RFQ, quotation, conversation (load, list and send), order, inventory, dispute, shipment, payout and payout destination. Each one refuses (403/404, or a cast error for `''`) or returns nothing, and the owners' own reads still work.

A probe confirmed that Mongoose sends an `undefined` owner as a filter that matches nothing, rather than dropping it. That is why these services needed no new guard code. The table pins that behaviour, so a driver or config change that broke it would fail the suite.

A role matrix checks the routes refuse the wrong role or tenant:

- a retail customer creating an RFQ;
- a buyer on supplier routes;
- a supplier or buyer on admin routes;
- a supplier reading another user.

## Before deploying Security Fix 3: legacy disputes (read-only check)

Security Fix 3 refuses new disputes on anything but a single-seller B2B order converted from a matching quotation. It does **not** touch disputes opened before it. Before deploying, someone with read access should run this read-only query against the production database (it changes nothing) and review the results with an administrator:

```js
// mongosh, against the production database. Read-only: one aggregate, no writes.
db.disputes.aggregate([
  { $lookup: { from: 'orders', localField: 'order', foreignField: '_id', as: 'order' } },
  { $unwind: '$order' },
  { $lookup: { from: 'quotations', localField: 'order.b2b.quotation', foreignField: '_id', as: 'quotation' } },
  {
    $match: {
      $or: [
        { 'order.channel': { $ne: 'B2B' } },                 // a retail order
        { 'order.sellers.1': { $exists: true } },             // more than one seller
        { 'order.b2b.quotation': null },                      // no quotation behind it
        { quotation: { $size: 0 } },                          // quotation missing
        { $expr: { $ne: [{ $first: '$quotation.seller' }, '$seller'] } }, // wrong seller
        { $expr: { $ne: [{ $first: '$quotation.buyer' }, '$buyer'] } },   // wrong buyer
      ],
    },
  },
  {
    $project: {
      disputeNumber: 1,
      status: 1, // OPEN, SELLER_RESPONDED and UNDER_REVIEW are still live
      orderNumber: '$order.orderNumber',
      channel: '$order.channel',
      orderStatus: '$order.status', // DISPUTED means the order is still frozen
      sellerCount: { $size: '$order.sellers' },
      openedAt: 1,
    },
  },
]);
```

For each row that is **live**:

- An administrator decides it through the existing admin dispute screen (resolve or reject). That releases the order through the existing `releaseOrder` path.
- Nobody should edit these records by hand.
- On a multi-seller order, check that the other seller's fulfilment and settlement were not held up by the freeze.

Closed rows need no action. They are kept as history.
