# The productService contract

The single sanctioned way to reach product data.

**Implementation:** [`server/src/services/product.service.js`](../server/src/services/product.service.js)
**Enforcement:** [`product.contract.test.js`](../server/tests/contract/product.contract.test.js) + [`product.dto.test.js`](../server/tests/contract/product.dto.test.js) — 78 specs
**Ownership map:** [MODULE_OWNERSHIP.md](./MODULE_OWNERSHIP.md)

---

## The rule

> **One product identity. One document. Two channel configurations.**
> **Person 2** owns this service (vendor product management). **Person 1**
> consumes it (customer, B2C and B2B buyer). Neither engineer queries the
> `products` collection directly from a feature module.

A product is one Mongo document carrying embedded `b2c` and `b2b` sub-documents.
There is no B2C product and no B2B product — there is a product that is offered
in one or both channels (§8, §68.6–10).

```
PRODUCT  (one document, one _id, one SKU per seller)
├── common ......... name, category, brand, media, specifications, variants
├── channels[] ..... ['B2C'] | ['B2B'] | ['B2C','B2B']
├── b2c {} ......... retail price, delivery, returns, support        (§11)
├── b2b {} ......... wholesale price, MOQ, tiers, lead time, terms   (§12)
├── inventoryMode .. SHARED | SPLIT
└── status ......... DRAFT → PENDING_REVIEW → APPROVED → PUBLISHED
```

### Why a service rather than the model directly

Two engineers building retail and wholesale in parallel will otherwise each grow
their own answer to *"what does this cost for this buyer?"* and *"may this buyer
see it?"*. Two answers to those questions is how a marketplace quotes a retail
price on a wholesale order. Both are answered here, once.

---

## What is implemented now, and what is not

The line is **mutation**.

| | Status | Why |
|---|---|---|
| Pure logic + ownership-checked reads | ✅ **Implemented** | These *are* the contract surface. Both engineers need them from day one of Phase 2, and none is a business workflow. |
| Anything that **writes** a product | 📋 **Declared only** | Signatures, preconditions, postconditions and audit obligations are fixed up front, so Person 2 implements the bodies (vendor catalog) to a settled specification instead of inventing one. Person 1 never calls a mutation — the buyer side builds against the read surface and the DTO. |

A declared function throws `ContractNotImplementedError` naming its phase and
owner. It never returns `undefined`, so a premature call fails loudly:

```
productService.create() is declared but not implemented.
Scheduled for Phase B, owned by Person 2.
```

---

## 1. Product creation

```js
create(input, sellerId, { session }) → Promise<Product>     // 📋 Person 2
```

| | |
|---|---|
| **Preconditions** | Seller is `APPROVED` · every requested channel is enabled on the SellerProfile (§5) · each requested channel carries a complete configuration (§13) |
| **Postconditions** | `status = DRAFT`, never `PUBLISHED` · `AuditLog.PRODUCT_CREATED` |
| **Invariant** | One document per SKU per seller. Never creates a second product for the other channel. |

## 2. Product update

```js
update(productId, patch, sellerId, { session }) → Promise<Product>   // 📋 Person 2
configureChannel(productId, channel, config, sellerId)               // 📋 Person 2
setB2CConfig(productId, config, sellerId)                            // 📋 Person 2
setB2BConfig(productId, config, sellerId)                            // 📋 Person 2
```

**The invariant `configureChannel` protects (§68.9–10):** writing the B2C
configuration must never read, touch or invalidate the B2B configuration, or the
reverse. Person 2 owns both, so this is not a boundary between engineers — it is
a boundary between two commercial agreements that happen to share a document. A
retail repricing must not silently move the wholesale price a buyer is quoting
against. This is the single most important rule in the contract.

`update` covers channel-agnostic data only. Channel configuration goes through
`configureChannel`, so a price change is always attributable to one channel in
the audit trail.

## 3. Product retrieval — all reads return the DTO

```js
getForSeller(productId, sellerId) → Promise<ProductDTO>          // ✅ full shape
getForBuyer(productId, { channel }) → Promise<ProductDTO>        // ✅ channel-scoped
list({ channel, sellerId, includeUnpublished, ... })             // ✅
  → Promise<{ items: ProductDTO[], total, page, limit }>
getDocumentForSeller(productId, sellerId) → Promise<Document>    // ⚠️ INTERNAL
```

`getForSeller` asserts ownership internally, so a caller cannot forget.
`getForBuyer` applies visibility, so an unpublished or wrong-channel listing is
indistinguishable from a missing one.

**`getDocumentForSeller` is the only function that returns a live Mongoose
document**, and it exists solely for the catalog service that owns writes. It is
named to be obvious at the call site: seeing it in a controller, or anywhere in
Person 1's buyer-side code, is the bug. Ownership is still asserted.

### The contract shape (DTO)

Every boundary-crossing read returns a **deep-frozen plain object**, not a
Mongoose document. A document is a live handle on a database row, and handing
one across the boundary leaks three things that are not part of this contract:

1. **Mutability.** `product.b2b.wholesalePrice = 1` then `.save()` anywhere in
   Person 1's buyer-side code would write straight through the boundary.
2. **Internals.** `$__`, `_doc`, `$set`, `populate`, `__v` are implementation.
3. **Lazy behaviour.** Virtuals and populated refs resolve differently depending
   on how the document was loaded, so the shape varies by caller.

```js
{
  id, seller,                       // strings — never ObjectId
  name, slug, brand, sku, productCode,
  category, subcategory,            // strings
  description, shortDescription, features[], specifications[], media[],
  channels[],                       // ['B2C'] | ['B2B'] | both
  b2c: { ... } | null,              // every §11 field, or null
  b2b: { ... } | null,              // every §12 field, or null
  inventoryMode, status,
  publishedAt, archivedAt, createdAt, updatedAt   // ISO 8601 strings
}
```

| Guarantee | Detail |
|---|---|
| Deep-frozen | Nested configs, `tierPrices`, arrays — all frozen |
| No Mongoose surface | `save`, `toObject`, `populate`, `_id`, `__v`, `$__` all absent |
| Ids are strings | `_id` deliberately absent; consumers never touch ObjectId |
| Dates are ISO strings | A `Date` is mutable (`setTime`); a string is not |
| Money unchanged | Still integer minor units; rates still basis points |
| JSON round-trips | `JSON.parse(JSON.stringify(dto))` equals the DTO |
| Arrays are copies | Mutating the source document does not alter an issued DTO |
| Idempotent | `toContractShape(dto)` equals `dto` |

**Channel scoping.** `toContractShape(product, { channel })` withholds the other
channel's configuration. Buyer-facing reads pass it — a retail buyer has no
business reading wholesale tier pricing or payment terms. `channels[]` still
reports the truth, so a consumer can tell the listing is offered in both.

| Caller | Projection |
|---|---|
| `getForBuyer` | scoped to the buyer's channel |
| `list` (buyer, `includeUnpublished: false`) | scoped to `channel` |
| `list` (seller dashboard, `includeUnpublished: true`) | full — both configs |
| `getForSeller` | full — the seller configured it, they may read it |

**Helpers accept either shape.** `resolveUnitPrice`, `assertOwnership`,
`assertOrderable`, `getChannelConfig` and the capability gates all work on a DTO
and on a document identically — asserted by the contract test at six sampled
quantities spanning every tier band (50, 99, 100, 499, 500, 5000).

> One consequence worth knowing: `resolveUnitPrice` no longer calls the model's
> `resolveTierPrice` method, because a DTO carries no methods. It uses the pure
> `resolveTierBand(b2bConfig, quantity)` instead. The frozen schema keeps its
> method, so the logic exists twice — deliberately, and locked by a test that
> asserts the two agree across quantities 50 to 1200, stepping by 7 (165 sampled
> points, crossing every band boundary). **Change one, change the other in the
> same commit.**

## 4. Product ownership validation

```js
assertOwnership(product, sellerId) → Product   // ✅ throws 404 on mismatch
isOwnedBy(product, sellerId) → boolean         // ✅
```

`middleware/sellerContext.js` enforces this at the HTTP boundary.
`assertOwnership` is the same rule for **service-to-service** calls, which do not
pass through middleware — Person 1's RFQ and B2B checkout flows load products this way.

**404, never 403.** Confirming that a product exists but belongs to someone else
lets a competitor enumerate a catalogue (§33). The response for "not yours" and
"does not exist" is byte-identical.

## 5. Product channel configuration

```js
isInChannel(product, channel) → boolean              // ✅
getChannelConfig(product, channel) → config | null   // ✅
assertChannelConfigured(product, channel) → config   // ✅ throws 400
getB2CConfig(product) / getB2BConfig(product)        // ✅
```

Use these rather than reaching for `product.b2b` directly. Field names then live
in one place, and a future rename is one edit rather than a grep through both
engineers' modules.

## 6. B2C configuration (§11)

Pricing · inventory intent · delivery · packaging · returns · customer support.
All money is integer minor units.

**Pricing rule:** a retail customer pays `offerPrice ?? retailPrice`. `mrp` is a
display comparison only and is never charged. Schema-enforced: `retailPrice ≤ mrp`
and `offerPrice ≤ retailPrice`.

## 7. B2B configuration (§12)

Wholesale price · MOQ · tier bands · supply · packaging · samples · delivery ·
payment terms · capability flags · business contact · wholesale terms.

**Tier bands** must not overlap — two bands matching one quantity means two
possible prices, which is a dispute waiting to happen. Only the highest band may
be open-ended, and no band may start below the MOQ. Schema-enforced.

**Capability gates** — these are what Person 1's buyer entry points key off (§21):

```js
isRfqEnabled(product)          // ✅ rfqEnabled && PUBLISHED
isChatEnabled(product)         // ✅ chatEnabled && PUBLISHED
isNegotiationEnabled(product)  // ✅ negotiationEnabled && PUBLISHED
```

All three require the listing to be live. A seller may switch any of them off on
a published product, and the gate must honour that immediately.

## 8. Product approval and status handling

```js
productStateMachine.assertTransition(from, to)   // ✅ table declared
submitForApproval(productId, sellerId)           // 📋 Person 2
reviewProduct(productId, decision, adminId)      // 📋 Person 2
transitionStatus(productId, to, actor)           // 📋 Person 2
```

```
DRAFT ──────────► PENDING_REVIEW ──────► APPROVED ──────► PUBLISHED
  ▲                     │                    │                │
  │                     ▼                    ▼                ▼
  └──────────────── REJECTED             ARCHIVED         SUSPENDED
```

**There is no `DRAFT → PUBLISHED` edge.** That absence is what makes §4 and
§68.17 true in code rather than in prose. A product reaches a marketplace only
through review.

**Seller approval and product approval are independent (§4, §68.16).** Approving
a seller publishes nothing. `PRODUCT_APPROVE` is admin-only and is not in the
VENDOR permission set — a seller can submit, unpublish and archive their own
products, and can never approve one.

## 9. Product visibility (§14, §68.42)

```js
buildVisibilityFilter({ channel, sellerId, includeUnpublished }) → filter   // ✅
isVisibleTo(product, channel) → boolean                                    // ✅
assertVisibleTo(product, channel) → Product                                // ✅ throws 404
```

**Every buyer-facing query spreads this filter** — catalog browse, search, the
RFQ product picker, a chat product reference:

```js
const filter = { ...buildVisibilityFilter({ channel: 'B2B' }), category };
await Product.find(filter);
```

`includeUnpublished: true` is for a **seller's own dashboard only**. Passing it
on a buyer-facing query is a data leak.

---

## 10. Inventory interaction boundary (§43, §68.11, §68.22–23)

> **The product service does not know stock levels.**

| Owns | Component |
|---|---|
| Inventory **mode** — a catalog decision | `productService` ✅ |
| Stock **counts** | `Inventory` collection |
| Every reservation, decrement, release | `inventoryService` — **Person 2**, inside `withTransaction` |

```js
getInventoryMode(product) → 'SHARED' | 'SPLIT'   // ✅
usesSharedInventory(product) → boolean           // ✅
```

Nothing in this service may read or write a stock number. The contract test
asserts that `getStock`, `reserve`, `decrementStock` and `available` are **absent**
and will fail if anyone adds them.

Person 1's checkout flows call `inventoryService` directly for availability. They
do not ask this service, and never compute availability themselves (§68.11, §68.14).

## 11. Pricing interaction boundary (§68.13)

```js
resolveUnitPrice(product, { channel, quantity }) → PriceQuote   // ✅
assertMeetsMoq(product, quantity)                               // ✅
assertOrderable(product, { channel, quantity })                 // ✅
```

**This service owns the LIST price and nothing else** — the retail/offer price for
B2C, and the MOQ-and-tier-resolved price for B2B.

It does **not** own, and must never compute:

| Concern | Owner |
|---|---|
| Taxes payable | tax service, Phase 7 |
| Shipping charges | shipping service, Phase 8 |
| Order totals | order services |
| Commission | commission engine — Person 2 |
| Settlement, payout | Person 2 |
| **Negotiated prices** | quotation service — **two-sided**, see MODULE_OWNERSHIP.md |

> **A negotiated price always beats this one.** Once a quote is accepted, the
> agreed unit price on the `QuotationVersion` is authoritative and
> `resolveUnitPrice` must not be consulted again for that order (§39, §40).
> The agreed price is snapshotted onto the order line at acceptance; nothing
> re-derives it.
>
> **That handover is a two-sided boundary, not a Person 2 detail.** Quotation is
> Person 2's model and core service — the vendor issues the quote, so the vendor
> owns it — while buyer-side acceptance is a Person 1 endpoint calling that same
> service. One model, two audiences: [MODULE_OWNERSHIP.md](./MODULE_OWNERSHIP.md).
> The acceptance transition, and the snapshot it takes, therefore belong to
> `quotationService` rather than to either engineer's controller — so the price
> is fixed once, and both sides read the same number afterwards.

`PriceQuote` returns integers only:

```js
{ channel, unitPrice, quantity, lineTotal, taxRateBasisPoints, tierApplied }
```

## 12. Seller ownership rules

| Rule | Where |
|---|---|
| One `SellerProfile` per `User` — DB-enforced unique | `SellerProfile.user` |
| One seller identity, one login, one dashboard (§1) | roles array on `User`; no second credential store |
| HTTP-boundary ownership | `requireSellerContext` + `requireSellerOwnership` |
| Service-to-service ownership | `assertOwnership` |
| Cross-seller access answers 404 | both layers |
| Client-supplied `sellerId` is never trusted (§58, §62) | ownership decided from the session |

---

## Consumption examples

**Person 1 — RFQ creation, checking a buyer may request a quote:**

```js
import productService from '../../services/product.service.js';

// Returns a frozen DTO scoped to B2B - not a mutable document.
const product = await productService.getForBuyer(rfq.productId, { channel: 'B2B' });
if (!productService.isRfqEnabled(product)) {
  throw ApiError.badRequest('This seller does not accept quote requests for this product');
}
const indicative = productService.resolveUnitPrice(product, { channel: 'B2B', quantity });
```

**Person 1 — starting a chat from a product page:**

```js
const product = await productService.getForBuyer(productId, { channel: 'B2B' });
if (!productService.isChatEnabled(product)) throw ApiError.badRequest('Chat unavailable');
// conversation.product = product._id  — one product identity, referenced not copied
```

**Person 2 — the vendor catalog list:**

```js
const { items, total } = await productService.list({
  channel: activeChannel,
  sellerId: req.sellerId,
  includeUnpublished: true,   // seller dashboard only
  page, limit,
});
```

---

## Changing this contract

The contract test **fails** when a frozen shape changes. That failure is the
signal, not an obstacle.

1. Stop. Do not edit the lock test to make it pass.
2. Talk to the other engineer.
3. Change the schema, the service, the contract test and this document in **one** commit.
4. Both engineers approve.

Locked shapes: `b2c`/`b2b` embedded (not refs) · the contract field list · the
`b2b` fields Person 1's RFQ, quote and chat flows read · the `b2c` fields
Person 1's retail flows read · `seller+sku` unique · money as integers · one
`SellerProfile` per user · the full `productService` surface · absence of stock
accessors · **the DTO field list, its immutability, the absence of Mongoose
surface on it, and agreement between `resolveTierBand` and
`Product.resolveTierPrice`**.

Person 2 authors both channel configurations — the vendor catalog owns `b2c` and
`b2b` alike. Person 1 reads whichever one their audience is entitled to: a
buyer-facing read is channel-scoped, so a retail buyer receives `b2b: null` and a
wholesale buyer receives `b2c: null`. Only the seller's own dashboard read
returns both. These fields are locked because dropping one breaks the consumer,
not because a channel belongs to a different engineer.
