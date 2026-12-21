# Super Admin — the platform control plane

Phase J. Person 2.

The console is the highest-value target in the platform: one account with reach
over every user, every order and the money. This document records what it can
do, what it deliberately cannot, and why each limit is where it is.

---

## 1. There is one login

An administrator signs in through `POST /api/v1/auth/login` exactly as everybody
else does, and receives the same token. What makes them an administrator is the
`ADMIN` row of the permission matrix in `server/src/constants/permissions.js`.

There is **no admin login endpoint, no admin session store and no separate
credential**. A second authentication system would be a second place for a
bypass to hide, and it would need its own lockout, rotation and audit — none of
which would be the ones already tested.

Promotion to administrator happens in one place: `server/scripts/create-admin.js`,
run against the database by someone with database access. No HTTP endpoint
creates the first administrator.

---

## 2. Two gates on every route

```js
router.use(authenticate, authorize(PERMISSIONS.ADMIN_PANEL_ACCESS));  // the console
…
authorize(PERMISSIONS.DISPUTE_MANAGE)                                  // the action
```

The first answers "may you open the console". The second answers "may you do
this particular thing". Not one route in `admin.routes.js` checks a role name;
`authorize` takes permissions, and the matrix is the only place the string
`ADMIN` participates in an authorisation decision.

### Read and write are different permissions

| Read | Write |
| --- | --- |
| `SELLER_READ_ANY` | `SELLER_APPROVE`, `SELLER_SUSPEND` |
| `PRODUCT_READ_ANY` | `PRODUCT_APPROVE` |
| `ORDER_READ_ANY` | *(no admin order write exists — see §5)* |
| `PAYMENT_READ_ANY` | `PAYMENT_REFUND` |
| `B2B_READ_ANY` | *(no admin B2B write exists — see §6)* |
| `AFFILIATE_READ_ANY` | `AFFILIATE_MANAGE`, `COMMISSION_MANAGE` |
| `USER_READ_ANY` | `USER_MANAGE`, and `ROLE_MANAGE` separately |
| `PLATFORM_SETTINGS_READ` | `PLATFORM_SETTINGS_MANAGE` |
| `AUDIT_LOG_READ` | *(nothing writes the audit log but the domain services)* |

Both halves currently resolve to the same `ADMIN` role, so the split changes
nothing today. It is what makes a narrower support or analyst role possible later
without reopening every route — and it is far easier to write the split now than
to retrofit it once something depends on the coarse grant.

`ADMIN` resolves to `[...PERMISSION_VALUES]` dynamically, so a new permission key
is granted to administrators automatically. That is exactly why each one must be
named on its own route rather than relying on the group gate.

---

## 3. The administrator safety rules

Enforced in `services/adminUsers.service.js`, not in a controller.

1. **No self-action.** An administrator cannot suspend themselves or change their
   own roles. Self-suspension locks the platform out of its own console by
   accident; self-role-change is escalation.

2. **The last active administrator cannot be removed.** Both routes to removing
   one are guarded — suspending the account, and taking the `ADMIN` role off it —
   because they are separate code paths that leave the same platform with nobody
   able to administer it.

3. **Roles are a closed set, and changing them is its own permission.** Being
   trusted to suspend a spammer is not the same capability as being able to mint
   an administrator, so `ROLE_MANAGE` is separate from `USER_MANAGE`.

Suspension and role changes both bump `tokenVersion`, so they take effect on the
person's very next request rather than whenever their current token expires. A
demotion that leaves elevated permissions live for fifteen minutes is not a
demotion.

### No hard delete, and no admin password reset

There is no `DELETE /admin/users/:id`. A user with orders, disputes and audit
history is not something to remove; suspension is reversible, auditable and keeps
the commercial record intact.

There is also no admin-set-password endpoint. Setting a password on somebody's
behalf means either transmitting it back through the console — into a log, a
screenshot or a support ticket — or storing it to hand over. The existing
recovery flow sends the user a link and shows nobody else the credential.
`POST /admin/users/:id/revoke-sessions` is the whole of what an administrator can
do to somebody's credentials, and it is a single `tokenVersion` bump.

---

## 4. Mass assignment has nowhere to land

Every schema in `admin.validation.js` is a closed Zod object, and Zod strips what
it does not declare. **No schema anywhere in the admin surface accepts** `role`,
`permissions`, `isAdmin`, `isSuperAdmin`, `status`, `spend`, `remainingBudget`, a
raw MongoDB operator, or a `sellerId` for a write.

The one place roles are accepted is `setRolesSchema`, which takes a complete
validated set against `ROLE_VALUES`, sits behind `ROLE_MANAGE`, and is refused on
the caller's own account by the service.

`limit` is capped at 100 on every list. An admin list without a ceiling is one
`?limit=100000` away from loading a collection into memory. Search terms are
bounded and escaped through `utils/escapeRegex.js` before they reach a `RegExp`,
because `.*` in a search box is a collection scan on demand and `(a+)+$` pins a
CPU core.

---

## 5. Orders are read-only

There is no `PATCH /admin/orders/:id` and no status editor.

An order's status is the **output** of a state machine driven by payment,
fulfilment and dispute events. An endpoint that set it directly would let a
console write `DELIVERED` onto an order nothing shipped — no shipment, no stock
movement, no payment — and every downstream figure would then be wrong in a way
no reconciliation could find. Operators move an order by causing the event:
refund it, resolve its dispute, cancel it through the fulfilment route.

---

## 6. Where the console writes, it writes through the owning service

| Admin action | Runs | Owned by |
| --- | --- | --- |
| Stock correction | `inventoryService.adjustStock` | Phase D |
| Refund | `paymentService.refund` via `fulfillmentService.refundOrder` | Phase E |
| Dispute decision | `disputeService.resolve` | Phase G/J |
| Seller approval | `sellerService` | Phase B |
| Campaign moderation | `sponsorshipService` | Phase I |

An administrator adjusting stock runs the same function a seller does, with the
same "cannot go below what is reserved" refusal, because it is literally the same
function. The admin layer supplies the permission and the audience; it does not
reimplement the rule.

**The owning seller on a stock correction is read from the inventory record**, not
from the request — a client-supplied `sellerId` would be a way to aim an
administrator's correction at somebody else's books.

**B2B is oversight only.** There is no admin write into an RFQ, a quotation or a
negotiation. Answering a clarification on a buyer's behalf would put the platform
inside a commercial negotiation between two of its customers.

---

## 7. Dispute resolution — the one money-moving decision

`POST /api/v1/admin/disputes/:id/resolve`, guarded by `DISPUTE_MANAGE` **and**
`PAYMENT_REFUND` together, because it genuinely needs both.

| Outcome | Effect |
| --- | --- |
| `BUYER_FAVOURED` | The full remaining refundable amount is returned |
| `PARTIAL` | An agreed allowance, **capped** by what remains refundable |
| `SELLER_FAVOURED` | No money moves; the order returns to its prior state |

### Order of operations, and why it is this way round

```
1. guard   the dispute is live, the order matches
2. REFUND  through Phase E, keyed on the dispute id, OUTSIDE any transaction
3. CLAIM   one conditional update settles who won the race
4. restock opt-in only
5. restore the order's own status, in a transaction
```

Refunding **before** claiming looks backwards and is the safe order. The refund is
idempotent on `dispute:<id>:dispute`, so a second administrator arriving at the
same moment asks Phase E for the same refund and receives the one already made.
Claiming first and then refunding would leave a window where the dispute reads
`RESOLVED` with an amount while the money never left — and that window is not
recoverable from the record alone.

**Restocking is opt-in and defaults to false.** Goods refunded because they arrived
damaged do not go back on the shelf, and a default of true would quietly resell
them.

A repeated decision returns the standing outcome with `alreadyResolved: true`
rather than erroring. A double-clicked *Resolve* is one decision, and it must
neither refund twice nor look like a failure.

---

## 8. Platform settings hold no secrets

`PlatformSetting` is a singleton with `strict: 'throw'` and a closed schema:
platform name, support email, maintenance state, and three registration limits.

**Never stored here:** the MongoDB URI, the JWT secret, the payment webhook secret,
the Cloudinary secret, `ADS_PLACEMENT_SECRET`, or any API key.

That is not an omission to be corrected. A secret in a database-editable settings
document is a secret anybody who reaches an admin session can read and change: it
turns one compromised console account into signed payment callbacks, forged ad
placements and minted tokens. Infrastructure credentials come from the
environment, live only in process memory, and rotate by deploy.

`platformSettings.service.js` applies an **explicit field-by-field allowlist** and
never spreads the request body. A request carrying `jwtSecret` is stripped by the
schema and would be refused by the model even if it were not.

---

## 9. Maintenance mode is server state

`middleware/maintenanceMode.js`, mounted in front of the whole v1 router.

A frontend-only maintenance switch stops nobody with curl, so the check lives on
the server. When it is on, every write returns `503` with `code:
'MAINTENANCE_MODE'` and a `Retry-After: 600` header.

**Three things stay open**, each preventing a specific way of locking the platform
out of its own recovery:

1. **Every safe read** (GET, HEAD, OPTIONS). Maintenance exists to stop writes
   during a migration. Blocking reads turns a partial outage into a total one for
   no extra safety, and failing preflight would break the console itself.
2. **Authentication.** Somebody has to be able to sign in to turn it off. A
   maintenance mode that blocks `/auth/login` is a locked door with the key inside.
3. **Anyone holding `ADMIN_PANEL_ACCESS`.** The people fixing the platform must be
   able to use it while it is down.

It **fails open**: if the settings read throws, the request proceeds. A database
blip must not take the platform down through the component meant to manage a
controlled outage.

The token is resolved lazily — `optionalAuthenticate` is called **only** once
maintenance is on — so the common case costs one cached map lookup and no
database read on any request.

Toggling it writes its own `MAINTENANCE_MODE_CHANGED` audit row, separate from the
`PLATFORM_SETTINGS_CHANGED` row, because "who took the platform down at 03:12" is
the first question asked afterwards and it should be one filtered query.

---

## 10. The audit trail cannot be rewritten

`recordAudit` is the only way a row is created, it is called by the domain
services rather than by controllers, and **nothing in the codebase updates or
deletes a row**. The admin surface over it is a single read:
`GET /admin/audit`, behind `AUDIT_LOG_READ`.

An audit trail an administrator can edit is not an audit trail.

Rows carry the actor, the action, the resource, the field-level before/after
delta, and the request id / IP / user agent. `scrub()` redacts credential-shaped
fields on the way in, so what is stored is what is safe to show. Dispute
correspondence is deliberately **not** copied into audit rows — it names people
and audit rows are kept forever; the decision and the amount are.

---

## 11. The dashboard totals no money

`GET /admin/dashboard` returns about thirty counts, every one computed in the
database via `countDocuments` with an indexed filter, run concurrently. Nothing
loads documents to count them and nothing is totalled in the browser.

**No money is totalled, deliberately.** GMV, revenue and outstanding refunds are
settlement figures, and settlement is Phase K. A dashboard number that
approximates the ledger is a number somebody quotes in a meeting and then
reconciles against the real one. The counts here are operational — "how many
things need attention" — which is what an operator opens the page to find out.

No index was added for the dashboard. Every filter matches an index that already
exists for its domain's own queries.

---

## 12. Routes

All under `/api/v1/admin`, all behind `authenticate` + `ADMIN_PANEL_ACCESS`.

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/dashboard` | `ADMIN_PANEL_ACCESS` |
| GET | `/users` | `USER_READ_ANY` |
| GET | `/users/:userId` | `USER_READ_ANY` |
| POST | `/users/:userId/suspend` | `USER_MANAGE` |
| POST | `/users/:userId/reactivate` | `USER_MANAGE` |
| PATCH | `/users/:userId/roles` | `ROLE_MANAGE` |
| POST | `/users/:userId/account-type` | `ROLE_MANAGE` — resolve a legacy Vendor + Affiliate account (docs/RBAC.md "One account type") |
| POST | `/users/:userId/revoke-sessions` | `USER_MANAGE` |
| GET | `/sellers` | `SELLER_READ_ANY` |
| GET · POST | `/sellers/verifications…` | `SELLER_APPROVE` |
| POST | `/sellers/:sellerId/suspension` | `SELLER_SUSPEND` |
| GET | `/products/pending` | `PRODUCT_APPROVE` |
| GET | `/products/:productId` | `PRODUCT_READ_ANY` |
| POST | `/products/:productId/review` | `PRODUCT_APPROVE` |
| GET · POST · PATCH | `/categories…` | `CATEGORY_MANAGE` |
| GET | `/inventory`, `/inventory/:productId` | `INVENTORY_MANAGE` |
| POST | `/inventory/:productId/adjust` | `INVENTORY_MANAGE` |
| GET | `/orders`, `/orders/:orderId` | `ORDER_READ_ANY` |
| GET | `/payments`, `/payments/:paymentId` | `PAYMENT_READ_ANY` |
| POST | `/payments/:paymentId/refund` | `PAYMENT_REFUND` |
| GET | `/b2b/rfqs`, `/b2b/quotations` | `B2B_READ_ANY` |
| GET · POST | `/disputes…` | `DISPUTE_MANAGE` |
| POST | `/disputes/:id/resolve` | `DISPUTE_MANAGE` + `PAYMENT_REFUND` |
| GET | `/affiliates`, `/affiliates/:id` | `AFFILIATE_READ_ANY` |
| POST | `/affiliates/:id/review` | `AFFILIATE_MANAGE` |
| PATCH | `/affiliates/:id/configuration` | `AFFILIATE_MANAGE` + `COMMISSION_MANAGE` |
| GET · POST | `/ads/campaigns…` | `SPONSORSHIP_MODERATE` |
| GET | `/audit` | `AUDIT_LOG_READ` |
| GET | `/settings` | `PLATFORM_SETTINGS_READ` |
| PATCH | `/settings` | `PLATFORM_SETTINGS_MANAGE` |

Category routes were narrowed from `PLATFORM_SETTINGS_MANAGE` to
`CATEGORY_MANAGE` in this phase: filing products correctly and putting the
platform into maintenance were sharing one permission, and they are different
jobs.

---

## 13. The console UI

`/admin/*`, gated by `RoleRoute` on the same permissions the API checks. Every
gate is a **courtesy** — the server re-authorises every request regardless of
what the browser rendered — but naming the real permission means a client gate
never hides a button while leaving the endpoint open.

Screens: Overview, Users, Sellers, Products, Inventory, Orders, B2B, Disputes,
Ads, Audit, Settings. `AdminNav` filters itself by permission, so a narrower
operations role added later gets a sensible console rather than a wall of links
that mostly fail.

Every high-impact action confirms first, and the confirmation states the
consequence in concrete terms — the dispute dialog names the amount that will be
refunded, the maintenance dialog says customers will not be able to order.

---

## 14. Test coverage

`server/tests/integration/adminPanel.api.test.js` — 61 specs, in the order of
what a wrong answer costs:

1. Every one of fifteen admin route prefixes refuses an anonymous caller (401), a
   customer (403), a vendor (403), and a multi-role account without `ADMIN` (403),
   and admits a real administrator (200).
2. Self-suspension and self-role-change refused; the active administrator count
   never reaches zero; suspension ends existing sessions on the next request.
3. `roles`, `permissions`, `isAdmin`, `isSuperAdmin`, `status` and `tokenVersion`
   smuggled into a request body are ignored; unknown roles refused; no password
   hash on any response shape.
4. A dispute refunds exactly once — under a repeated call, and under three
   concurrent calls; partial capped at what remains refundable; restock opt-in;
   the deciding administrator invisible to both parties.
5. Stock cannot be pushed below what is reserved or below zero; the owning seller
   comes from the record; no order status editor and no hard delete exist.
6. Audit rows written with actor and reason, readable, unrewritable.
7. No secret storable under any name; maintenance blocks writes, leaves reads,
   auth and the console open, and can be turned back off.
