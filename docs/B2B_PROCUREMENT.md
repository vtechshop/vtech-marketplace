# B2B procurement

Phase F. Two-sided: **Person 1** owns RFQ and Conversation (the buyer creates
them); **Person 2** owns Quotation (the seller issues it).

---

## The flow

```
Buyer                                   Supplier
─────                                   ────────
create RFQ ────────────────────────────▶ inbox (NEW)
                                         open (VIEWED)
        ◀──────────── ask a question ─── (CLARIFICATION_REQUESTED)
answer ───────────────────────────────▶
        ◀───────────── quotation v1 ──── (RFQ → QUOTED)
counter v2 ───────────────────────────▶ (NEGOTIATING)
        ◀────────────── revision v3 ────
accept ──▶ ORDER (channel B2B) + stock reserved + RFQ WON
         ▶ payment (Phase E, unchanged)
```

---

## The architectural decision worth reading

**There is no `Negotiation` collection. Negotiation is the quotation version
chain.**

Phase F was specified with a separate negotiation domain. Building one would
have produced a second collection with the same fields, the same immutability
requirement and the same acceptance semantics as `QuotationVersion` — because a
seller's revision and a buyer's counter-offer *are the same object*: a set of
prices, quantities and terms proposed by someone at a point in time.

Two chains cannot be kept consistent. If a buyer's counter lives in
`negotiations` and a seller's revision in `quotation_versions`, then "what are
the current terms?" has two candidate answers, and the **order is built from
whichever the conversion code happens to read**.

So there is one append-only chain. Each version carries:

| Field | Meaning |
|---|---|
| `authorType` | `BUYER` or `SELLER` — who moved |
| `kind` | `QUOTE` / `COUNTER` / `FINAL` — what kind of move |
| `previousVersion` | what it answers |

A negotiation *is* the walk from version 1 to version N. `migrations/009`
covers it.

---

## Models

| Model | Owner | Notes |
|---|---|---|
| `RFQ` | P1 | One buyer → **one** supplier. A multi-supplier basket is refused, not split. |
| `Quotation` | P2 | The thread header. **Holds no prices.** |
| `QuotationVersion` | P2 | One immutable set of terms. Append-only, enforced by pre-hooks. |
| `Conversation` | P1 | Exactly two participants. |
| `Message` | P1 | Attachments carry a `publicId` and **no** `url` field. |

`Order` gained a `b2b` snapshot block and a partial unique index on
`b2b.quotation`. `Product.js` and `SellerProfile.js` were **not** touched.

### Why `Quotation` holds no prices

Every price, quantity, total and term lives on a version. That split is what
makes immutability *enforceable* — versions refuse updates outright, while the
status on the header is allowed to move. If prices lived on the header they
would have to be mutable to support revision, and "the accepted quotation is
immutable" would become a promise rather than a property.

---

## Status vocabulary

Phase F **added** `DRAFT` and `WITHDRAWN` to `RFQ_STATUS`; the other eight names
were already in `constants/status.js` from §67 and were reused rather than
renamed. Mapping from the generic procurement vocabulary:

| Spec | This project | Why |
|---|---|---|
| SUBMITTED | `NEW` | sent, supplier has not opened it |
| CLARIFICATION_REQUIRED | `CLARIFICATION_REQUESTED` | existing name |
| RESPONDED | `QUOTED` | a quotation exists |
| CLOSED | `WON` / `LOST` / `REJECTED` | "closed" alone loses *why* |

`QUOTE_STATUS` was already complete and is used unchanged.

---

## What is never trusted from a client

| Field | Where it actually comes from |
|---|---|
| buyer | `req.auth.userId` |
| seller | derived from the **products** on the RFQ, or `req.sellerId` |
| product identity, name, SKU, tax rate | the catalogue, at write time |
| every total | recomputed server-side in integer paise |
| order price | copied from the accepted version, never re-derived |

**`unitPrice` on a quotation line IS taken from the request** — and that is
correct here and nowhere else. A quotation exists precisely because the price is
not the catalogue price. What the request still cannot set is the tax rate, the
counterparty, or any total.

MOQ **is** enforced when an RFQ is created: every item's quantity must be a
whole number at or above the listing's minimum order (and at or below its
maximum, when it publishes one), and the request is refused with a 422 naming
the item (`lines.<i>.quantity`) otherwise. It is enforced again at order
conversion, on the agreed quantity — a quotation may still name fewer units.
(Until December 2026 an RFQ could ask below the minimum; requests stored then
are kept and answered as they are.)

A new RFQ also needs where the goods go: delivery city, a state from the
country's list and a valid postal code (India: a 6-digit PIN code), checked with
the shared `fieldRules.js`. Every item must be an eligible wholesale listing
(B2B-visible, open to quote requests) from ONE supplier; an item from another
supplier is refused with a 422 under `lines.<i>.productId`.

---

## Acceptance and conversion

One transaction does all of it:

1. A **conditional update** claims the acceptance:
   `updateOne({_id, status: {$in: LIVE}, acceptedVersion: null}, {...})`.
   `matchedCount === 0` means somebody else won.
2. The agreed version is snapshotted onto a new `Order` (channel `B2B`).
3. Stock is reserved through `inventoryService.reserveForOrder(..., channel: 'B2B')`.
4. The RFQ closes as `WON`.

A short line in step 3 rolls **the acceptance itself** back — better than an
accepted quotation nobody can deliver.

The loser of a race is not shown an error. It reads the winner's result and the
response says `alreadyAccepted: true`, because from the buyer's point of view
their acceptance succeeded, once.

**Idempotency has two layers**: the conditional update, and the partial unique
index `one_order_per_quotation` on `Order.b2b.quotation` underneath it.

---

## Isolation

Every read is scoped in the **query**, never fetched-then-compared:

- `rfqService.getForBuyer(id, buyerId)` filters on `buyer`
- `rfqService.getForSeller(id, sellerId)` filters on `seller`
- `conversationService.loadForParticipant(id, userId)` filters on `participants.user`

There is no function in any of the three services that takes an id alone.
Everything unauthorized answers **404, not 403** — a 403 confirms the id exists,
and in a marketplace, establishing that buyer X is negotiating with supplier Y
is commercially valuable to Y's competitors on its own.

Unsent drafts are invisible to the counterparty: a supplier's `DRAFT` quotation
404s for the buyer, and a buyer's `DRAFT` RFQ never appears in the supplier's
inbox.

### Security Fix 3 — drafts, buyer identity, disputes

**A draft RFQ is the buyer's alone.**
- `rfqService.getForSeller` excludes `DRAFT` in its query, so every supplier
  action (view, question, decline, quote, open a thread) 404s on a draft.
- `listForSeller` with `status=DRAFT` returns nothing.
- `quotationService.createForRfq` re-checks the status independently.
- No thread is opened for a draft: `openForRfq` refuses it (409 for the buyer,
  404 for the supplier). The thread opens when the request is sent.
- Threads that older code opened on drafts are hidden from the supplier's
  inbox, unread count and reads until the draft is sent.
- `rfqService.submit` is one conditional write (`status: DRAFT` → `NEW`), so
  concurrent sends, or a send racing a withdrawal, produce one transition and
  one notification.

**A supplier never learns who the buyer is while negotiating.**
- `RFQ.toSellerJSON` and `Quotation.toSellerJSON` carry no buyer name, email,
  phone or account id.
- The supplier inbox (`listRowsForUser`) labels every buyer "Business buyer"
  with `id: null`, for RFQ threads and product enquiries alike.
- What a supplier does see: the products, quantities, target prices,
  requirements, and the delivery city, state, pincode and expected date.
- Once a quotation is accepted, the order's own seller sees the shipping and
  billing address (recipient name and phone) needed to fulfil it — no email,
  no account id. Other sellers and buyers get 404.
- `Dispute.toSellerJSON` and `Shipment.toSellerJSON` also no longer carry the
  buyer's account id.

**A dispute is only for a single-seller B2B order.** `disputeService.open`
requires all of the following:
- the buyer owns the order;
- `channel: 'B2B'`;
- exactly one seller;
- `b2b.quotation` pointing at a quotation with this buyer, this seller and this
  order.

Anything else gets 409, retail and legacy multi-seller retail orders included,
and nothing is frozen. The order screen's `canDispute` uses the same rule
(`isEligibleForDispute`).

---

## Attachments

Chat uploads land in `FOLDERS.CHAT_ATTACHMENTS`, which `config/storage.js` lists
in `ALWAYS_PRIVATE` — Cloudinary stores them `type: 'authenticated'` and no
public URL exists. `Message.attachments` has **no `url` field at all**, not a
nullable one: a nullable column on a private asset is an invitation for a future
handler to populate it, and one populated row is a permanent leak.

`signAttachment` establishes membership **before** minting a URL. That order is
the security property — a signed URL is a bearer token, and once handed to the
wrong person it cannot be recalled.

---

## API

### Buyer — `/api/v1/customer/b2b`

| Method | Path | Permission |
|---|---|---|
| `GET` | `/products` · `/products/:productId` | `B2B_QUOTE_REQUEST` |
| `GET`/`POST` | `/rfqs` | `B2B_QUOTE_REQUEST` |
| `GET` | `/rfqs/:rfqId` | `B2B_QUOTE_REQUEST` |
| `POST` | `/rfqs/:rfqId/submit` · `/withdraw` · `/clarifications/answer` | `B2B_QUOTE_REQUEST` |
| `GET` | `/quotations` · `/quotations/:id` · `/quotations/compare/:rfqId` | `B2B_QUOTE_REQUEST` |
| `POST` | `/quotations/:id/counter` · `/reject` | `B2B_QUOTE_REQUEST` |
| `POST` | `/quotations/:id/accept` | `B2B_QUOTE_REQUEST` **+** `B2B_ORDER_PLACE` |
| `GET`/`POST` | `/conversations`, `/conversations/:id/messages` | `CHAT_READ` / `CHAT_SEND` |

Acceptance needs two permissions because a buyer who may negotiate but not
commit spend is a real arrangement in procurement.

### Supplier — `/api/v1/vendor/b2b`

Guarded by `requireSellerContext` (approved sellers only), then per-route:
`B2B_RFQ_READ`, `B2B_RFQ_RESPOND`, `B2B_QUOTE_MANAGE`,
`B2B_NEGOTIATION_MANAGE`, `CHAT_READ`/`CHAT_SEND`.

Quoting an RFQ needs `B2B_RFQ_RESPOND` **and** `B2B_QUOTE_MANAGE` — a junior
sales account can legitimately answer questions without being allowed to commit
the business to a price.

---

## Invariants the test suite proves

- One quotation can never become two orders (sequential **and** concurrent).
- A quotation version cannot be updated or deleted — the model throws.
- An accepted quotation cannot be revised, countered or rejected.
- A `FINAL` offer blocks further counters from **both** sides.
- A buyer cannot accept while their own counter is the latest word.
- Cross-buyer, cross-seller and non-participant access all answer 404.
- A supplier cannot quote products that are not theirs.
- Conversion holds stock through the Phase D boundary; a short line rolls the
  whole acceptance back.
- B2B last-stock race: two buyers, one lot, exactly one order.
- The agreed price survives to the order and does **not** move when the product
  is repriced afterwards.
- Every stored B2B amount is an exact integer of paise.
- No `b2borders` or `b2bproducts` collection exists.

---

## Not built in this phase

- B2B order **fulfilment** (confirm, ship, track) — Phase G.
- Disputes — Phase G.
- Attachment **upload** endpoint. The storage, the model, the privacy rules and
  the signing endpoint all exist; the multipart upload route lands with the
  media work in a later phase. Attachments can be attached by `publicId` today.
- RFQ broadcast to several suppliers at once. One RFQ, one supplier is a
  deliberate constraint, not a gap — the buyer sends several requests.
