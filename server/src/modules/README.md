# Feature modules

Each business capability gets one folder here, owning its own routes, controller,
service and validation:

```
modules/<name>/
├── <name>.routes.js       Express router: authenticate -> authorize -> validate -> handler
├── <name>.controller.js   Thin HTTP layer, reads req.validated, returns via ApiResponse
├── <name>.service.js      Business logic, no req/res, unit testable
├── <name>.validation.js   Zod schemas
└── <name>.model.js        Mongoose schema, if the module owns one
```

Mount it in `src/routes/v1/index.js`. See `docs/API_CONVENTIONS.md` for the full recipe.

Currently present: `auth/`, `users/` — foundation only.

## Planned modules and their owners

Not yet built. Ownership is by **market side** — demand versus supply/platform —
not by layer and not by channel, so each directory below belongs to exactly one
engineer.

| Module directory | Owner | Scope |
|---|---|---|
| `customer/` | Person 1 | Customer auth surface, profile, addresses, dashboard |
| `catalog/` | Person 1 | Browse, search, filters, product detail — **read-only** |
| `cart/` | Person 1 | Cart, wishlist, checkout |
| `orders/` | Person 1 | Retail orders, tracking, returns, reviews |
| `b2b-buyer/` | Person 1 | Buyer registration and profile, supplier discovery, RFQ creation, quote comparison, buyer negotiation, B2B checkout and orders |
| `chat/` | Person 1 | Buyer conversation endpoints |
| `vendor/` | Person 2 | Vendor registration and verification, catalog, media, inventory, pricing, orders, fulfilment, RFQ inbox, quotations, seller negotiation, chat inbox |
| `affiliate/` | Person 2 | Affiliate registration, links, tracking, commissions, conversions, payouts |
| `sponsor/` | Person 2 | Sponsored campaigns, ads, submission, budget, placement (mounted at `/sponsorships`) |
| `admin/` | Person 2 | All platform oversight, reporting and moderation — admin capabilities always belong to Person 2 |

There is no single `b2b/` module. B2B is split down the middle: Person 1 owns the
buyer experience in `b2b-buyer/` and `chat/`, Person 2 owns the vendor and admin
half inside `vendor/` and `admin/`.

`catalog/` is the non-obvious one. The directory is Person 1's because the
shopper-facing endpoints are demand-side, but `Product.js` is frozen and every
`productService` mutation belongs to Person 2. Person 1 reads through the
deep-frozen DTO and never writes to the collection — which is why `catalog/` will
have no `catalog.model.js`.

## Two-sided domains: one core service, two module directories

Five domains have a buyer half and a vendor/admin half. Each gets **one model and
one core service** — never a buyer copy beside a vendor copy — and the rule that
decides the owner is: **whoever owns the CREATE action owns the model and the core
service.** The other engineer implements only their own routes, controller and
validation on top of it.

| Domain | Core service | Owner (creates the record) | Buyer-side directory | Vendor/admin directory |
|---|---|---|---|---|
| RFQ | `rfq.service.js` | Person 1 — the buyer raises it | `b2b-buyer/rfq/` | `vendor/rfq-inbox/`, `admin/` |
| Quotation | `quotation.service.js` | Person 2 — the vendor issues it | `b2b-buyer/quotations/` | `vendor/quotations/`, `admin/` |
| Negotiation | `negotiation.service.js` | Person 2 — it lives on the vendor quotation | `b2b-buyer/negotiation/` | `vendor/negotiation/`, `admin/` |
| B2B conversation | `conversation.service.js` | Person 1 — the buyer opens it | `chat/` | `vendor/chat-inbox/`, `admin/` (moderation) |
| Orders | `order.service.js` | Person 1 — the buyer places it | `orders/`, `b2b-buyer/orders/` | `vendor/orders/`, `vendor/fulfilment/`, `admin/orders/` |

So a module directory does **not** imply a service of its own. A shared core
service lives once in `src/services/`, and the two module folders that face it hold
only their audience's HTTP surface, each guarded by its own permissions. State
transitions belong to the core service, never a controller, so both audiences move
a record through the same lifecycle — that is the whole reason the service is not
duplicated.

Product, inventory, and payment/settlement/payout are single-owner rather than
two-sided: Person 2 owns the model and service, Person 1 consumes them —
`catalog/` reads products, checkout reads availability and initiates payment.

The authoritative ownership document, including models, client pages, shared files
and the merge-conflict guide, is [`docs/MODULE_OWNERSHIP.md`](../../../docs/MODULE_OWNERSHIP.md).
It governs if anything here drifts.
