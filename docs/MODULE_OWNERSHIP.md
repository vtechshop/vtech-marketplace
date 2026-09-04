# Module ownership

Who owns which files, and which files neither engineer touches alone.

Companion to [PRODUCT_SERVICE_CONTRACT.md](./PRODUCT_SERVICE_CONTRACT.md).

> **A note on references.** `§` numbers and "master spec rule N" throughout this
> document and [PRODUCT_SERVICE_CONTRACT.md](./PRODUCT_SERVICE_CONTRACT.md) refer
> to the **FINAL MASTER SPECIFICATION**, which is held outside this repository.
> It is the single source of truth for product requirements; these documents are
> the source of truth for how the code is organised to meet them.

---

## THE AUTHORITATIVE RULE

> **For every two-sided domain:**
>
> 1. **The owner of the CREATE action owns the model and the core service.**
> 2. The other engineer implements **only** their audience-specific endpoints,
>    controllers and UI.
> 3. **Admin capabilities always belong to Person 2.**
> 4. **Never** create duplicate models or duplicate core services.
> 5. Both engineers use the **same** shared model/service contract.

This rule is authoritative for the project. It resolves every boundary question
that is not answered explicitly below — including domains not yet designed.

Applying it to a new domain is a two-minute conversation, not a design meeting:
*who creates the record?* That engineer authors the model and core service. The
other adds their own endpoints on top.

---

## The split

Ownership is by **market side**, not by layer and not by channel.

| | Person 1 | Person 2 |
|---|---|---|
| **Side** | **DEMAND** — the people who buy | **SUPPLY + PLATFORM** — the people who sell, and who run the place |
| **Audiences** | Customer · B2C shopper · B2B buyer | Vendor · Affiliate · Sponsor · Super Admin |
| **Owns** | Storefront, cart, checkout, retail orders, RFQ creation, quote comparison, buyer negotiation, B2B checkout, buyer chat | Vendor catalog, inventory, pricing, fulfilment, quotations, affiliate, sponsored ads, all admin |
| **Consumes from the other** | `productService`, `inventoryService`, `quotationService`, `negotiationService` | `rfqService`, `conversationService`, `orderService` |

**B2B is split down the middle, not given to one person.** Person 1 owns the
*buyer* experience; Person 2 owns the *vendor and admin* side.

---

## ⚠️ TWO-SIDED DOMAINS — confirmed and authoritative

Six domains have a buyer half and a vendor/admin half. Each gets **one model
and one core service**, with endpoints split by audience. Duplicating any of
them violates the master specification's "do not duplicate B2B systems".

The first five were confirmed explicitly. The sixth (B2B Dispute) is derived by
applying the authoritative rule — which is what the rule is for.

### RFQ — Person 1 owns model + core service

*The buyer creates the RFQ.*

| Person 1 (owner) | Person 2 (consumer) |
|---|---|
| create · list · withdraw | receive · accept/reject · request clarification · **admin management** |

### Quotation — Person 2 owns model + core service

*The vendor issues the quotation.*

| Person 2 (owner) | Person 1 (consumer) |
|---|---|
| create · submit · revise · withdraw · **admin management** | view · compare · accept · reject |

### Negotiation — Person 2 owns model + core service

*Negotiation lives on the vendor quotation.*

| Person 2 (owner) | Person 1 (consumer) |
|---|---|
| seller counter · seller final | buyer offer · buyer counter |

### B2B Conversation — Person 1 owns model + core service

*The buyer opens the conversation.*

| Person 1 (owner) | Person 2 (consumer) |
|---|---|
| buyer inbox · send · read receipts | vendor inbox · reply · **moderation** |

### Orders — Person 1 owns model + core service

*The buyer places the order.*

| Person 1 (owner) | Person 2 (consumer) |
|---|---|
| place · pay · track · cancel | fulfil · ship · refund · **admin management** |

### B2B Dispute — Person 1 owns model + core service

*Derived from the authoritative rule, not separately enumerated:* the master
specification (§48) has the **buyer** raise a dispute, so under rule 1 Person 1
owns the model and core service.

| Person 1 (owner) | Person 2 (consumer) |
|---|---|
| open · submit evidence · respond as buyer | vendor response · evidence · **admin decision and resolution** |

### Supporting rules for two-sided domains

1. **One model. One collection. One core service.** Never a `BuyerRFQ` and a
   `VendorRFQ`.
2. The **non-owning** engineer never writes to the collection directly — they
   call the core service, exactly as with `productService`.
3. Each core service gets a **contract test** locking its public surface
   *before* the second engineer builds against it.
4. Audience endpoints live in that engineer's own module directory, guarded by
   their own permissions.
5. State transitions belong to the **core service**, never a controller
   (master spec rule 10). Either side requesting a transition goes through it.
6. Cross-service reads return **DTOs**, never Mongoose documents (rule 7).

### Ownership at a glance

| Domain | Model + core service | Buyer-side endpoints | Vendor/admin endpoints |
|---|---|---|---|
| Product | **P2** | read-only browse · search · detail, via DTO | P2 |
| Inventory | **P2** | read-only availability, via service | P2 |
| RFQ | **P1** | P1 | P2 |
| Quotation | **P2** | P1 | P2 |
| Negotiation | **P2** | P1 | P2 |
| B2B Conversation | **P1** | P1 | P2 |
| Orders | **P1** | P1 | P2 |
| B2B Dispute | **P1** | P1 | P2 |
| Payment · settlement · payout | **P2** | P1 initiates at checkout | P2 |
| Payment attempt (`Payment`, `PaymentEvent`) | **P2** — built in Phase E | P1's checkout calls `orderService.initiatePayment`, which is `paymentService.initiate` | P2 (`/admin/payments`, refunds) |
| RFQ (`RFQ`) | **P1** — built in Phase F | P2's supplier inbox: view, clarify, respond, reject | P2 |
| Quotation (`Quotation`, `QuotationVersion`) | **P2** — built in Phase F | P1's buyer: view, compare, counter, accept, reject | P2 |
| Negotiation | **P2** — it IS the quotation version chain, no separate model | both sides append versions | P2 |
| B2B conversation (`Conversation`, `Message`) | **P1** — built in Phase F | P2's supplier inbox and replies | P2 |
| B2B order conversion | **P1** — `orderService.createFromQuotation` | called by P2's `quotationService.acceptAsBuyer` inside its transaction | P2 |
| Shipment (`Shipment`) | **P2** — built in Phase G | P1's buyer tracks it through scoped reads | P2 |
| Dispute (`Dispute`) | **P1** — built in Phase G | P2's supplier views and responds | P2 (`resolve()`, Phase J) |
| B2B fulfilment lifecycle | **P2** — `fulfillment.service.js` | P1 drives cancel, confirm delivery, request refund | P2 |
| Affiliate (`AffiliateProfile`, `Referral`) | **P2** — built in Phase H | a customer claims a referral through `/affiliate/attribute` | P2 (`/admin/affiliates`) |
| Commission (`Commission`) | **P2** — built in Phase H | none: an affiliate reads their own, nobody else's | P2 (read-only; Phase K settles) |
| Sponsored campaign (`SponsoredCampaign`) | **P2** — built in Phase I. No sponsor role: a campaign belongs to a SellerProfile and is managed with `SPONSORSHIP_MANAGE` | a shopper only ever sees a labelled placement | P2 (`SPONSORSHIP_MODERATE`) |
| Ad event (`AdEvent`) | **P2** — built in Phase I | reported by the storefront against a SIGNED placement, never a campaign id | P2 |

---

## 🔴 SHARED — do not modify independently

Changing any of these affects the other engineer. **Both must agree before the
change, and it lands in one commit with both approvals.**

### Frozen contracts

| File | Note |
|---|---|
| `server/src/models/Product.js` | **FROZEN.** Authored by Person 2 (vendor catalog); read by Person 1 through the DTO. |
| `server/src/models/SellerProfile.js` | **FROZEN.** Person 2 owns the vendor lifecycle; Person 1 reads it for supplier discovery. |
| `server/src/services/product.service.js` | Person 2 implements the mutations; Person 1 depends on the read surface and DTO. |
| `server/tests/contract/product.contract.test.js` | Enforcement. Editing it to make a build pass defeats its purpose. |
| `server/tests/contract/product.dto.test.js` | Locks the DTO shape Person 1 codes against. |
| `docs/PRODUCT_SERVICE_CONTRACT.md` · `docs/MODULE_OWNERSHIP.md` | The contracts themselves. |

**Future frozen contracts.** Each two-sided core service joins this table once
written, together with its contract test: `rfq.service.js`,
`quotation.service.js`, `negotiation.service.js`, `conversation.service.js`,
`order.service.js`, `inventory.service.js`.

### Phase 0 infrastructure

| File | Why shared |
|---|---|
| `server/src/utils/money.js` | Every price, commission, settlement and payout in both lanes. |
| `server/src/utils/withTransaction.js` | Atomicity for inventory (P2) and checkout (P1). |
| `server/src/utils/stateMachine.js` | Every lifecycle in both lanes. |
| `server/src/domain/order.stateMachine.js` | The order transition table. Extracted from `order.service.js` in Phase E so `payment.service.js` (P2) can walk PAYMENT_PENDING → PAYMENT_VERIFIED → CONFIRMED without importing P1's service back and creating a cycle. **One table, no copies.** P1 still owns the buyer-side edges, P2 the fulfilment ones. |
| `server/src/services/payment.service.js` | **P2 core.** Fills the `initiate` / `verify` seam P1's `order.service.js` declared in A4. Every path to a paid order goes through it. |
| `server/src/services/payment/provider.contract.js` | The gateway interface. A new provider is one module against this file; no business logic moves. |
| `server/src/services/rfq.service.js` | **P1 core.** Buyer creates the RFQ; P2's supplier inbox calls these same functions. |
| `server/src/services/quotation.service.js` | **P2 core.** Seller issues the quote; P1's accept/reject/counter endpoints call these same functions. Negotiation is the version chain — see docs/B2B_PROCUREMENT.md. |
| `server/src/services/conversation.service.js` | **P1 core.** Buyer opens the thread; access is by membership, not ownership. |
| `server/src/models/QuotationVersion.js` | Append-only. Enforced by pre-hooks, not by convention. |
| `server/src/services/fulfillment.service.js` | **P2 core.** Seller dispatches, so the model (`Shipment`) and service are theirs; P1's buyer endpoints — track, cancel, confirm delivery, request a refund — call the same functions. |
| `server/src/services/order.service.js` · `rfq.service.js` | **P1 core.** Phase J added `listForAdmin`/`getForAdmin` to each rather than letting the admin module query `Order` and `RFQ` directly: the query that reaches a collection belongs to the lane that owns it, whoever the caller is. Both are read-only and add no rule. |
| `server/src/services/dispute.service.js` | **P1 core.** Buyer opens the case; P2's supplier endpoints respond through the same service. `resolve()` is the Phase J seam. |
| `server/src/services/settlement.subscribers.js` | Where Phase K attaches to commerce. Subscribes to DELIVERED, CANCELLED and REFUNDED — deliberately NOT to PAID, because a paid order is not an earned one. |
| `server/src/domain/events.js` | **THE event bus. One registry, both lanes.** Phase L moved it here from `orderEvents.js` because notifications react to ~40 facts that are not orders. Adding an event name is append-only; changing `emit`'s failure policy is a cross-lane decision. |
| `server/src/services/notification.service.js` · `notificationDelivery.service.js` · `notificationTemplate.service.js` · `notificationPreference.service.js` | **Shared infrastructure, P2-authored.** Both lanes' domains emit events it observes; neither lane owns the recipient. It holds NO business rule — it never decides whether an order is paid or a seller approved. |
| `server/src/services/notification.subscribers.js` | The entire coupling between notifications and every other domain. **Append only**: both engineers add handlers for their own events here, and conflicts are resolved by keeping both. |
| `server/src/modules/shared/notification.controller.js` | A router FACTORY mounted on all four audience trees. One ownership guard, written once — four copies would be four places to miss it. |
| `server/src/constants/notifications.js` | The notification catalogue: type, category, audience, channels and the VARIABLE ALLOWLIST. Append only; the allowlist is enforced against templates and payloads. |
| `server/src/domain/orderEvents.js` | **The seam between commerce and everything downstream.** Payment and fulfilment EMIT; affiliate (and later sponsored ads, settlement, notifications) SUBSCRIBE. Emit after the commit, handlers are guarded, and every handler must be idempotent AND derivable from the order alone. |
| `server/src/services/affiliate.service.js` · `commission.service.js` | **P2 core.** The affiliate account, referral codes, attribution and commission arithmetic. Phase K adds `PAYABLE -> PAID` and nothing else — it never recalculates a commission. |
| `server/src/services/sponsorship.service.js` · `adServing.service.js` | **P2 core.** Campaign lifecycle and eligibility; selection, signed placements and atomic spend. |
| `server/src/services/settlement.service.js` · `payout.service.js` · `payoutProfile.service.js` | **P2 core.** The financial engine: the ledger, the balance cache, seller earnings and reversal, and the only code in the system that sends money out. `payout.service.js` covers BOTH sellers and affiliates — one model, one lifecycle, one provider integration; see docs/SETTLEMENT.md §15 for why splitting them would be worse. |
| `server/src/models/SettlementLedgerEntry.js` | **Append only, enforced by pre-hooks.** No update to a financial field, no delete, at any level. A correction is another entry. Changing this file's immutability guards is a cross-lane decision. |
| `server/src/services/payout/provider.contract.js` | The payout rail interface. A new rail is one module against this file; no business logic moves. The mock is refused in production. |
| `server/src/services/adminUsers.service.js` · `adminDashboard.service.js` · `platformSettings.service.js` | **P2 core.** The Super Admin control plane. `adminUsers` holds the self-suspension and last-administrator rules; the other two are read-only aggregation and an allowlisted settings writer. |
| `server/src/middleware/maintenanceMode.js` | Mounted in front of the whole v1 router, so it affects **both** lanes. Safe methods, `/auth` and `ADMIN_PANEL_ACCESS` always pass; it fails open. Changing what it blocks is a cross-lane decision. |
| `server/src/utils/escapeRegex.js` | Shared. Every surface that builds a `RegExp` from a search term goes through it — catalogue search (P1), admin user and order search (P2). |
| `server/src/constants/status.js` | Shared vocabulary. A rename breaks both lanes silently. |
| `server/src/constants/permissions.js` | RBAC matrix. **Append only** — never reorder or rename. |
| `server/src/constants/roles.js` | One seller role, one customer role. |
| `server/src/middleware/sellerContext.js` | Cross-seller isolation (§33). Highest-severity file in the repo. |
| `server/src/middleware/authenticate.js` · `authorize.js` | Central auth. **One** authentication system (rule 3). |
| `server/src/modules/auth/*` | The existing shared auth module. Customer, vendor, affiliate and admin sign-in all resolve through it — separate routes and UI, one credential store (rule 2, rule 3). |
| `server/src/modules/users/*` | The existing shared account module. Person 1 extends it for customer profile; Person 2 reads it for admin user management. |
| `server/src/modules/admin/*` | **P2 only.** An OPERATIONS layer: it supplies the permission, the audience and the DTO, and calls the service that owns each domain. It holds no business rule of its own — see docs/SUPER_ADMIN.md §6. |
| `server/src/models/AuditLog.js` · `services/auditLog.service.js` | Both lanes append; the action vocabulary is shared. |
| `server/src/config/storage.js` | Private-file rules: vendor documents (P2), B2B attachments (both). |
| `server/src/routes/v1/index.js` | Mount table. **Append only.** |
| `server/src/app.js` · `config/env.js` | Middleware order is load-bearing; env is append only. |
| `server/scripts/migrate.js` · `migrations/*` | **Both engineers add their models here**, or production ships without indexes (R7). |
| `client/src/components/ui/*` | Shared UI kit. Person 1 authors it (highest screen volume); Person 2 composes. |
| `client/src/lib/money.js` | Mirror of the server convention. |
| `client/src/constants/roles.js` | Mirror of the server role and permission catalogue. **Append only** — RBAC.md requires it be updated in the same commit as the server matrix. |
| `client/src/api/client.js` · `endpoints.js` · `app/router.jsx` | **Append only.** |

**Append-only files will conflict routinely.** Expected and harmless: resolve by
keeping **both** sides. Never resolve by deleting the other engineer's line.

---

## 🔵 PERSON 1 — demand side

Customer · B2C storefront · B2B buyer.

**Server**

```
src/models/          Address, Cart, CartItem, Wishlist, RetailOrder,
                     RetailOrderItem, OrderTracking, ReturnRequest, Review,
                     B2BBuyerProfile, RFQ, RFQItem, B2BOrder, B2BOrderItem,
                     B2BConversation, B2BConversationParticipant,
                     B2BChatMessage, B2BChatAttachment, B2BChatReadReceipt,
                     B2BDispute, Enquiry
src/modules/customer/    auth/ profile/ addresses/ dashboard/
src/modules/catalog/     browse/ search/ filters/ product-detail/   ← read-only via productService
src/modules/cart/        cart/ wishlist/ checkout/
src/modules/orders/      retail orders · tracking · returns · reviews
src/modules/b2b-buyer/   registration/ profile/ dashboard/ supplier-discovery/
                         rfq/ quotations/ negotiation/ checkout/ orders/
src/modules/chat/        buyer conversation endpoints
src/services/            cart.service.js  checkout.service.js
                         rfq.service.js          ← CORE, shared contract
                         conversation.service.js ← CORE, shared contract
                         order.service.js        ← CORE, shared contract
```

**Client**

```
src/pages/            Home, ProductList, ProductDetail, Search, Cart, Wishlist,
                      Checkout, OrderConfirmation, Orders, OrderTracking,
                      Reviews, Blog, CMS pages
src/pages/account/    profile, addresses, dashboard, settings
src/pages/b2b/        register, dashboard, suppliers, discovery, rfq/*,
                      quotations/*, compare, negotiation/*, checkout, orders/*
src/pages/b2b/chat/   buyer inbox + conversation
src/components/ui/*   AUTHORS the shared kit
src/features/         cart/ auth/ chat-buyer/
```

---

## 🟢 PERSON 2 — supply side + platform

Vendor · Affiliate · Sponsored Ads · Super Admin.

**Server**

```
src/models/          SellerVerification, SellerSellingChannel, SellerTeamMember,
                     SellerPermission, SellerDocument, ProductVariant,
                     ProductMedia, ProductApproval, Category,
                     Inventory, InventoryReservation, Shipment, TrackingEvent,
                     Quotation, QuotationItem, QuotationVersion,
                     Negotiation, NegotiationEvent, PurchaseOrder,
                     Payment, CommissionRule, CommissionTransaction,
                     SettlementRecord, Payout, LedgerEntry,
                     Affiliate, AffiliateLink, AffiliateClick,
                     AffiliateConversion, AffiliateCommission, AffiliatePayout,
                     SponsoredCampaign, SponsoredAd, AdPlacement, AdBudget,
                     ModerationReport, PlatformSetting, CmsPage
src/modules/vendor/      registration/ auth/ profile/ verification/ dashboard/
                         products/ channels/ media/ inventory/ pricing/
                         orders/ fulfilment/ documents/ settings/
                         rfq-inbox/ quotations/ negotiation/ b2b-orders/ chat-inbox/
src/modules/affiliate/   registration/ dashboard/ links/ tracking/
                         commissions/ conversions/ payouts/
src/modules/sponsor/     campaigns/ ads/ submission/ budget/ placement/
src/modules/admin/       dashboard/ vendors/ customers/ b2b/ products/ orders/
                         affiliates/ sponsors/ rfq-oversight/ reviews/
                         cms/ settings/ audit/ reports/ moderation/
src/services/            inventory.service.js    ← CORE, shared contract
                         quotation.service.js    ← CORE, shared contract
                         negotiation.service.js  ← CORE, shared contract
                         payment.service.js      ← CORE, shared contract
                         commission.service.js  settlement.service.js
                         payout.service.js  affiliate.service.js
                         sponsorship.service.js
                         + the declared mutations in product.service.js
```

**Client**

```
src/pages/vendor/     login, register, pending, changes-required, suspended,
                      overview, profile, verification, channels, team, settings,
                      documents, products/*, inventory/*, pricing/*, orders/*,
                      fulfilment/*, rfq/*, quotations/*, negotiations/*,
                      b2b-orders/*, chat/*
src/pages/affiliate/  register, dashboard, links, tracking, commissions, payouts
src/pages/sponsor/    campaigns, ads, budget, performance
src/pages/admin/      dashboard, vendors, customers, b2b, products, orders,
                      affiliates, sponsors, rfq, reviews, cms, settings,
                      audit, reports
src/features/         vendor/ affiliate/ admin/ chat-vendor/
```

---

## Rules of engagement

**Person 1 never writes to `products`, `inventory`, `quotations`,
`negotiations` or any money collection.** Use the core services. Product reads
return a deep-frozen DTO, so an accidental write is structurally impossible.

**Person 2 never writes to `rfqs`, `b2bconversations` or `orders` directly.**
Those are Person 1's models; use their core services.

**`getDocumentForSeller` is off limits outside Person 2's catalog service.** It
is the one function returning a live Mongoose document.

**Neither engineer computes a price the other side owns.** Person 1 does not
compute commission. Person 2 does not compute a buyer's cart total.

**Neither adds a second seller identity, a second product document, or a second
authentication system.** Master spec rules 1–3 are architectural, not stylistic.

**Both add their models to `migrations/001-initial-indexes.js`** as each phase
lands, and **both append to `AUDIT_ACTIONS`** rather than reusing a loose name.

**If a feature requires changing a frozen contract: STOP and report it.** Do not
modify it silently.

---

## Merge conflict guide

| File | Expected | Resolution |
|---|---|---|
| `constants/permissions.js` · `routes/v1/index.js` · `endpoints.js` · `router.jsx` · `env.js` · `migrations/` | Frequent | Keep **both** sides |
| `models/Product.js` · `models/SellerProfile.js` · `services/product.service.js` | **Should not happen** | Stop — contract change, back it out |
| Any two-sided core service | Occasional | Keep both; the contract test must still pass unedited |

---

## Current state

Phase 0 complete. Phase 1 architecture preparation complete — contract designed,
documented and locked by 78 specs, including the `toContractShape()` DTO.
Ownership reconciled to the final two-person split, with the two-sided table
confirmed and the CREATE-action rule made authoritative.

**No business workflow is implemented.** Every mutation in `productService`
throws `ContractNotImplementedError`. Only `auth/` and `users/` modules exist.

Baseline: **186/186 tests · 22/22 Atlas smoke · lint and build clean.**
