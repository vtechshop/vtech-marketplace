# Release readiness

The Phase O record: what was audited across domain boundaries, what was found,
and what an operator must do before and after a deploy.

---

## 1. The defect this phase existed to find

Every domain suite passed. Every domain was correct. **The retail business line
did not work end to end**, and no domain suite could have noticed.

A B2C customer could register, browse, search, add to cart, check out and pay.
Then it stopped:

| Step | Wholesale (B2B) | Retail (B2C) — before |
|---|---|---|
| Seller sees the order | `GET /vendor/b2b/orders` | **no route existed** |
| Process / ready / ship | works for any channel | reachable only if the id were already known |
| Buyer confirms delivery | `POST /customer/b2b/orders/:id/confirm-delivery` | **CUSTOMER lacks `B2B_ORDER_PLACE`** |
| Settlement (fires on `DELIVERED`) | works | **never fired** |

`fulfillmentService.listForSeller` was called from exactly one place, which
hard-coded `channel: CHANNELS.B2B`, and its query schema had no `channel` field.
So there was no request a vendor could make that returned a retail order.

The consequence chain: the customer is charged → the seller cannot find the
order → nobody can mark it delivered → **no B2C sale ever produces a seller
earning, and no B2C affiliate commission ever becomes payable**. The money is
collected and stuck.

The corroborating detail is that `PERMISSIONS.ORDER_MANAGE` — the retail
fulfilment permission — is granted to the VENDOR role and used by **zero
routes**. The surface was designed and never wired.

### Why no earlier phase saw it

Phase D proved stock is held correctly. Phase E proved payment is correct.
Phase G proved fulfilment is correct. Phase K proved that a *delivered* order
settles correctly. Every one of those is true. None of them asks whether a
delivered retail order is **reachable** — a gap between two domains is invisible
to both of their suites, and shows up for the first time on the day a customer
pays.

### The fix

Three changes, no new architecture, no new models, no service rewritten:

1. `listSellerOrdersSchema` accepts an optional `channel`, and the controller
   uses `channel ?? CHANNELS.B2B`. **The default is unchanged**, so the
   wholesale console behaves exactly as before and no deployed client moves.
2. `POST /customer/orders/:orderId/confirm-delivery`, guarded by the
   `ORDER_READ_OWN` already on that router. This is a **mount, not new logic** —
   `fulfillmentService.confirmDelivery` already takes a `buyerId` and resolves
   through `getForBuyerOrThrow`, so ownership was never enforced by the route
   prefix. The B2B route is untouched. There is deliberately no second
   implementation: `DELIVERED` is what settlement listens for, and two code
   paths that both deliver an order are two chances to settle it twice.
3. The vendor console gains a Wholesale/Retail switch; the customer's order page
   gains a Confirm delivery button driven by a new additive
   `canConfirmDelivery` field, so the client never reproduces the state machine.

Proven by `journeys.api.test.js`, which now walks a retail sale from browse to
settled ledger entry through real endpoints only.

---

## 2. Cross-domain architecture

Verified mechanically, not by reading:

- **No circular dependencies.** The 31 services form a clean DAG.
- **No duplicate domain systems.** One `Product`, one `Order`, one `Payment`,
  one `Payout` (with `payeeType`), one admin login, one event bus.
- **Model ownership is disjoint** except for nine deliberately shared models.
  Each was checked: `payment` and `fulfillment` write disjoint field sets on
  `Order` (`paymentStatus`/`payment.*` versus `status`/`fulfillment.*`);
  `payout` moves money between buckets on `SellerBalance` whose `$inc` pairs sum
  to zero and whose ledger states `recomputeBalance` derives from; `affiliate`
  and `seller` write only a hard-coded role constant to `User` via `$addToSet`.
- **Every atomic order transition is guarded on its FROM state** and matches
  `ORDER_TRANSITIONS`. Checked by script across all `Order.updateOne` calls.
- **No raw Mongoose document crosses a service boundary.** Every controller
  response is a `toXJSON()`, a `toContractShape()`, or an explicit field list.
- **No external call inside a Mongo transaction.** The only `provider.`
  references inside `withTransaction` are `provider.name`, a property read.

---

## 3. The smoke sequence

The Phase O journey suites **are** the smoke sequence, executed on every run
against an in-memory replica set with mock providers. No real money, no real
customer data, no external network call.

| O19 step | Covered by |
|---|---|
| Customer: browse → search → product → cart → checkout | `journeys` — B2C customer journey |
| Payment: initiate → verify (+ replay) | `journeys` — payment applied once |
| Vendor: product → inventory → fulfilment | `journeys` — seller sees and ships a retail order |
| B2B: RFQ → quotation → order | `integration` — B2B negotiation |
| Affiliate: referral → attribution → commission | `journeys` — affiliate commission |
| Ads: campaign → approval → serving | `integration` — sponsored ads |
| Admin: review → oversight → audit | `integration` — admin control plane |
| Notifications: event → in-app delivery | `journeys` / `integration` — event chain |

`npm run smoke` remains the fast foundation check (auth, RBAC, refresh-token
rotation, stolen-token detection) against a real database on an ephemeral port.

---

## 4. Scheduled work — the operational requirement

**There is exactly ONE scheduled job in this codebase.** `server/render.yaml`
declares a cron service for the affiliate commission sweep, and for that one
only - because it is the single sweep whose absence is not degraded reporting
but money that never moves (audit A2). Nine sweeps exist as bounded,
idempotent, concurrency-safe service functions; the other eight still have no
scheduler, and none was invented for them. What actually calls them today, and
what breaks if nothing does:

| Sweep | Triggered today | If it never runs |
|---|---|---|
| `inventory.releaseExpired` | opportunistically on **every order placement** (bounded to 20) | stock stays held longer on a quiet platform; self-heals on the next order |
| `settlement.releaseDueEntries` | admin sweep endpoint, **and per-payee inside `requestPayout`** | nothing — a payout releases its own due entries first |
| `commission.promotePayable` | **the `marketplace-affiliate-housekeeping` cron in `server/render.yaml`**, daily at 02:00 UTC, running `npm run housekeeping:affiliate` | **affiliates can never be paid.** APPROVED -> PAYABLE is the only edge into PAYABLE, and a payout claims only PAYABLE rows, so every payout request answers "There is nothing payable to pay out yet" for ever |
| `notificationDelivery.processDue` | **the in-process scheduler** (`notifications.deliver` in `server/src/maintenance/index.js`), every `NOTIFICATION_SWEEP_INTERVAL_MS` (unset: one minute in production, off elsewhere); also `POST /api/v1/admin/notification-deliveries/process` by hand | **email and push are never sent.** In-app notifications are unaffected |
| `notificationDelivery.recoverStale` | the same scheduled job, just before each `processDue` | a crashed send still goes out (`processDue` claims expired leases), but sits as PROCESSING in the admin screen until then |
| `payment.expireStaleAttempts` | nothing | a stale attempt holds stock until the inventory sweep releases it |
| `quotation.expireLapsed` | nothing | nothing — expiry is enforced **at accept time**, not by the label |
| `rfq.expireOverdue` | nothing | a cosmetic status only |
| `sponsorship.expireElapsed` | nothing | nothing — `isServable(now)` is re-checked at serve time |

**Email and push delivery no longer needs an external cron.** The API process
sends due deliveries and recovers crashed ones itself, every
`NOTIFICATION_SWEEP_INTERVAL_MS` (unset: one minute in production; off on any
non-production machine unless set, so a developer pointed at a shared database
cannot take its deliveries). It is safe on several
instances at once: each delivery is claimed with one conditional update, and a
retried send carries the same provider idempotency key. It is OFF wherever
`PAYMENT_SWEEP_INTERVAL_MS=0`, and `NOTIFICATION_SWEEP_INTERVAL_MS=0` turns it
off on its own. **If you turn it off, something else must call the endpoint
below, or no email or push is ever sent.** (The affiliate commission sweep
above needs no arranging either - the blueprint declares it. Delete that cron
service and affiliate payouts stop working, so if you drive it from a
different scheduler, drive it from something.)

The endpoint stays, for an administrator draining a backlog by hand (the admin
screen's button) or for a deployment that drives delivery from outside the
process:

```
POST  https://<api-host>/api/v1/admin/notification-deliveries/process
      Authorization: Bearer <admin access token>
      Content-Type:  application/json

      { "limit": 50 }
```

Requires the `NOTIFICATION_MANAGE` permission; an unauthenticated call is 401.
An admin access token expires after `JWT_ACCESS_EXPIRES_IN` (15 minutes by
default), so an unattended cron cannot hold one for long - another reason the
in-process job is the default. The path is pinned by a regression spec so it
cannot drift away from this document again.

**Every minute** is the right cadence, and it follows from the existing retry
schedule rather than being a guess: `NOTIFICATION_RETRY_MINUTES` defaults to
`1,5,30`, so a first retry becomes due one minute after a failure. A sweep less
frequent than that turns a one-minute backoff into whatever the sweep interval
is.

`limit` bounds the batch (default 50, max 500). Each delivery is claimed with a
lease, so concurrent sweeps cannot double-send, a crashed sweep's work is
reclaimed by the next one, and running it twice in the same second is safe.

A five-minute nudge to the settlement sweep and a low-traffic-hours inventory
sweep are hygiene, not correctness.

Each sweep is asserted idempotent by `integration.api.test.js` — including a
spec that runs an expired-reservation release three times and checks the stock
is credited **once**.

---

## 5. Financial invariants

Traced end to end through real endpoints, asserted against the database:

- **No money created or destroyed.** Seller net + platform fee reconstructs the
  order gross to the paise. Every ledger amount is a non-negative integer.
- **No double settlement.** Confirming delivery twice produces exactly one
  `SELLER_EARNING`.
- **The cache never disagrees with the ledger.** `recomputeBalance` derived from
  immutable rows equals the cached `SellerBalance` on every field.
- **No double payment.** Replaying a verification commits stock once.
- **No double refund.** A repeated seller cancellation refunds once, in full.
- **No double payout.** Ledger entries are claimed with a conditional update;
  a partial claim aborts rather than paying "some of what I saw".
- **Affiliate money is a separate rail.** A commission never appears as a
  deduction on the seller's ledger.
- **Ad budget identity:** `budget = spend + remainingBudget`, integers, moved by
  one conditional `$inc`.

---

## 6. Inventory invariants

- **No overselling.** Two buyers racing for the last unit: exactly one payment
  attempt is accepted.
- **Hold semantics are correct at each stage:** placing an order holds nothing;
  opening a payment attempt reserves; verification commits (`onHand` falls,
  `reserved` returns to zero); cancellation restores.
- **Release is idempotent** across repeated sweeps.

---

## 7. Known limitations

- **No scheduler.** Section 4 above is the operational contract.
- **Retail fulfilment is served by the `/vendor/b2b/orders/*` action routes.**
  The actions were always channel-agnostic and the listing now takes a channel,
  so the path is complete — but the URL says `b2b` for a retail order. A
  dedicated `/vendor/orders` mount is cosmetic and deferred (P3).
- **Rate limiting is per-instance and in-memory** (see `docs/HARDENING.md`).
- **Index removal is deferred** — `inbox_recent` supersedes a prefix, and
  `Product` carries four redundant single-field indexes. Dropping an index is
  one-way on a live collection.
- **Mock payment, payout and email providers** are refused in production and a
  real provider must be configured before launch.
- **GST remittance is not modelled**; discount funding is assumed seller-funded
  (documented in `docs/SETTLEMENT.md`).

---

## 8. Creating the first administrator

`ADMIN` is absent from `SELF_ASSIGNABLE_ROLES`, so nobody can register as one.
The first admin is made from the command line, against the production database:

```
cd server
npm run create-admin
```

**Use the interactive prompts.** The script also accepts
`--email`/`--password`/`--name`, but a password passed as an argument lands in
the shell history and in the process list of every user on the box. The
interactive password prompt suppresses echo.

The script is safe to run more than once:

- the account already exists **and is an admin** → it says so and changes nothing
- the account exists and is **not** an admin → it is promoted, and
  `tokenVersion` is incremented so the new role takes effect on the next
  request rather than whenever the current access token happens to expire
- the account does not exist → it is created with `roles: ['ADMIN']`

It never creates a second identity for the same person, and it never invents a
default password.

---

## 9. Deploy checklist

0. **Confirm Atlas Cloud Backup is enabled and a test restore has been done.**
   This application takes no backups and cannot; see `docs/DEPLOYMENT.md`.
   Take a snapshot before step 2 on an existing database.
1. Configure everything in **§9 of `docs/HARDENING.md`**. The first four items
   fail the boot if wrong. `server/render.yaml` declares every variable the
   platform needs, with each secret marked `sync: false`.
2. `npm run migrate` against the target cluster — safe either side of the code
   deploy, no backfill. Then `npm run migrate:status` to confirm 0 pending.
3. Verify `GET /health` returns 200 and `database.readyState === 1`.
4. Confirm the boot log's `Maintenance scheduler started` line lists
   `notifications.deliver` (§4). **If it does not, no email or push is ever
   sent, silently** — either leave `PAYMENT_SWEEP_INTERVAL_MS` and
   `NOTIFICATION_SWEEP_INTERVAL_MS` non-zero, or arrange your own periodic call
   to `POST /api/v1/admin/notification-deliveries/process`.
5. Create the first Super Admin with `npm run create-admin` (§8).
6. Confirm the boot log carries **no** `[config]` warnings you did not expect —
   each one names a rail that is refusing to operate.
7. Run `npm run smoke` against the deployed database to confirm auth, RBAC and
   refresh-token rotation end to end.

**Rollback:** code rolls back from the Render/Vercel dashboard. Migrations are
forward-only by design (index-only, additive, no `down()`), so older code over a
newer schema is safe. Data has no application-level undo — that is what the
immutable ledger means, and why step 0 exists.
