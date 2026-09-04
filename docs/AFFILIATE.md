# Affiliate programme

Phase H. Owner: **Person 2**.

---

## The flow

```
affiliate applies ──▶ PENDING ──(admin)──▶ ACTIVE
                                             │
                                    referral code issued
                                             │
visitor follows /api/v1/r/CODE ──▶ click counter++, redirect ?ref=CODE
                                             │
              customer signs in ──▶ POST /affiliate/attribute
                                             │
                                    Referral (ACTIVE, 30d window)
                                             │
order PAID ──────────────────────▶ Commission PENDING
order DELIVERED ─────────────────▶ APPROVED
+ hold days (sweep) ─────────────▶ PAYABLE
Phase K ─────────────────────────▶ PAID

cancelled ───────────────────────▶ reversed IN FULL
refunded  ───────────────────────▶ reversed PROPORTIONALLY
```

---

## The two rules you must know

### Attribution: **LAST VALID REFERRAL WINS**

A customer who follows two affiliates' links is attributed to the **second**,
and the window restarts from that moment. The earlier referral is marked
`SUPERSEDED` and **kept** — "which affiliate did this customer come through, and
when did that change?" is the first question asked when a commission is queried.

Chosen over first-touch because it is the one rule a customer's own behaviour
can be reconciled against: the last link they clicked is the one they can point
at. Enforced by a **partial unique index** — at most one `ACTIVE` referral per
customer — so two concurrent clicks cannot both win.

### Self-referral: **an affiliate cannot earn from their own account's order**

Checked twice: at attribution, where the message can explain itself, and again
at commission time, because an account can become an affiliate *after* being
attributed.

Deliberately narrow. Blocking a household, a shared office or a business that
legitimately buys through its own promoter would need identity data this system
does not have and should not collect — and a rule that pretends to more
certainty than it has is worse than a clear narrow one.

---

## Attribution binds to an account, not a cookie

The public endpoint `/api/v1/r/:code` records an **anonymous click against a
counter** and redirects. It creates no attribution, because there is nobody to
attribute yet. A `Referral` row is written only when a signed-in account claims
the code.

That is a trade. Cookie attribution converts a few more anonymous visitors, at
the cost of a bearer token anyone can copy into their own checkout, and a visit
trail for people who never became customers. Binding to the account means an
attribution can only ever be claimed by the person it belongs to.

**Anti-enumeration**: a valid code and an invalid one produce the *same*
redirect. No 404, no error body, no affiliate name, id or commission data. The
endpoint cannot be used to harvest the code space.

**What is deliberately not stored**: no IP, no user agent, no device
fingerprint, no query strings. `source` is the affiliate's own campaign label
and `landingPath` is a path with no query.

---

## Money

| Property | Value |
|---|---|
| Basis | order **subtotal** — goods only |
| Rate | integer **basis points** (500 = 5%) |
| Arithmetic | `applyRate` — integer paise in, integer paise out |
| Rounding | **HALF_UP** at the half-paise |
| Floats | none: no `parseFloat`, no `toFixed`, no unbounded division |

**Not tax**, which the marketplace remits to the government and never keeps.
**Not delivery**, which pays a courier. Paying a percentage of either would mean
paying out a share of money the business never earned.

### Partial reversal arithmetic

```
refundedFractionBp = round(refunded × 10000 / grandTotal)   // ≤ 1e13, safe
reversal           = applyRate(commission.amount, fractionBp)
```

Computing `amount × refunded / total` directly would overflow
`Number.MAX_SAFE_INTEGER` on a large order — 1e9 × 1e9 = 1e18, and 2^53 ≈ 9e15.

Reversal is **cumulative**: each call reverses only what is not yet reversed, so
a refund event delivered twice, or two partial refunds in sequence, both come
out right. **The record is never deleted** — a reversal is an entry, because
"why did my balance drop?" is the first thing an affiliate asks.

---

## Why commission is not payable at delivery

```
PENDING  ──▶ APPROVED ──▶ PAYABLE ──▶ PAID
 paid       delivered     window      Phase K
                          closed
```

The gap between `APPROVED` and `PAYABLE` is the return window
(`AFFILIATE_HOLD_DAYS`, default 15). Paying commission on goods that come back
is how an affiliate programme funds returns fraud.

`PAYABLE` is as far as Phase H goes. **Phase K owns `PAID`** — nothing here
writes it, and `PAID → PAYABLE` is not an edge, because correcting settled money
is a compensating ledger entry, not a status flip.

---

## The event seam

Phase H attaches to the commercial flow through **one file**:
[`affiliate.subscribers.js`](../server/src/services/affiliate.subscribers.js).
Payment does not know commissions exist; fulfilment does not know commissions
exist. They emit facts about orders via
[`domain/orderEvents.js`](../server/src/domain/orderEvents.js).

| Event | Emitted by | Handler |
|---|---|---|
| `order.paid` | `payment.service` `applyOutcome` | `ensureForOrder` |
| `order.delivered` | `fulfillment.service` `confirmDelivery` | `approveForOrder` |
| `order.cancelled` | `fulfillment.service` + `order.service` | `reverseForOrder({full})` |
| `order.refunded` | `payment.service` `refund` | `reverseForOrder` (proportional) |

**Three rules make this safe:**

1. **Emit after the commit**, never inside the transaction. A subscriber must
   not be able to roll back a payment.
2. **A subscriber cannot break the emitter.** Handlers are individually wrapped;
   a throw is logged and swallowed.
3. **Therefore every handler is idempotent AND derivable from the order alone.**
   `ensureForOrder` is both the event handler and the recovery sweep. An event
   bus without that property is a bus that silently loses money.

Without the seam, `payment.service.js` would grow an affiliate call, then a
sponsored-ads call, then a notification call — each one a new way for a payment
to fail.

---

## Idempotency

| Operation | Mechanism |
|---|---|
| Attribution | partial unique index `one_active_referral_per_customer`; same-affiliate re-follow refreshes the window instead of churning rows |
| Commission creation | **unique index on `Commission.order`** |
| Approval | conditional update on `PENDING` |
| Reversal | cumulative + conditional on the `reversedAmount` that was read |
| Payable promotion | conditional update on `APPROVED` |

`Commission.order` is unique on **order alone**, not `{affiliate, order}`: a
compound key would let two affiliates both earn from one sale, which is exactly
the "one order must not produce multiple commissions" failure.

---

## Security

- **An affiliate is not a seller.** The `AFFILIATE` bundle contains no seller,
  admin or sponsorship permission. Tested.
- No endpoint accepts an `affiliateId`, a `commissionAmount` or a
  `rateBasisPoints` from an affiliate. Rates are administrative
  (`AFFILIATE_MANAGE` + `COMMISSION_MANAGE`).
- Reads are scoped in the **query**, never fetched-then-compared. Another
  affiliate's commission answers **404, not 403**.
- An affiliate is never shown the customer behind a referral — only a
  six-character opaque suffix — and a commission exposes the order **number**,
  never the order id or its contents.
- Suspension stops future attribution and expires live referrals. It
  deliberately does **not** void commissions already earned: that is a
  commercial decision with legal consequences, and making it silently in code
  would take it away from whoever is entitled to make it.

---

## Configuration

```bash
AFFILIATE_ATTRIBUTION_WINDOW_DAYS=30   # LAST VALID REFERRAL restarts this
AFFILIATE_DEFAULT_RATE_BASIS_POINTS=500 # 500 = 5%
AFFILIATE_HOLD_DAYS=15                  # return window before PAYABLE
AFFILIATE_REFERRAL_BASE_URL=            # blank disables the generated link
```

Per-affiliate overrides (rate, B2B rate, eligible channels, window) are set
through `PATCH /api/v1/admin/affiliates/:id/configuration`.

**B2B is opt-in per affiliate.** A wholesale order can be a hundred times the
size of a retail one, and a rate that is sensible for the first is ruinous for
the second — so `eligibleChannels` defaults to `['B2C']` and there is a separate
`b2bCommissionRateBasisPoints`.

---

## API

### Affiliate — `/api/v1/affiliate`

| Method | Path | Guard |
|---|---|---|
| `POST` | `/register` | `authenticate` — the caller is not an affiliate *yet* |
| `POST` | `/attribute` | `authenticate` — the caller is a **customer** being referred |
| `GET` | `/me` | `authenticate` (answers `isRegistered: false` too) |
| `PATCH` | `/me` | `AFFILIATE_PROFILE_MANAGE` |
| `GET` | `/dashboard`, `/referrals` | `AFFILIATE_DASHBOARD_READ` |
| `GET` | `/commissions`, `/commissions/:id` | `COMMISSION_READ_OWN` |

`/register` and `/attribute` are deliberately not behind an affiliate
permission — the first would make the programme unjoinable, the second would
mean only affiliates could be referred.

### Public

`GET /api/v1/r/:code` — unauthenticated, counts a click, redirects. Exposes
nothing.

### Admin — `/api/v1/admin/affiliates`

`AFFILIATE_MANAGE` for review; **plus** `COMMISSION_MANAGE` for rate
configuration, because deciding what somebody earns is a money decision and an
administrator who may approve an application is not automatically one who may
set its rate.

An administrator cannot set a commission **amount**, mark one paid, or reverse
one by hand. An endpoint that let somebody type a figure into a balance would
make the audit trail decorative.

---

## Invariants the test suite proves

- One order pays **one** commission — sequentially and concurrently.
- A client-supplied code, status, rate or amount is ignored.
- Self-referral earns nothing, even with an attribution forced into place.
- A cancelled order reverses in full; a half refund reverses half; two partial
  refunds accumulate; repeated and concurrent reversals never over-reverse.
- Suspension does not void earned commissions.
- An affiliate cannot reach seller or admin endpoints, or set their own rate.
- One affiliate cannot list or open another's commissions (404).
- No customer identity appears anywhere in an affiliate response.
- The public endpoint answers identically for valid and invalid codes.
- Every stored amount is an exact integer of paise; commission ≤ basis.
- A normal customer checkout is unaffected by the programme.

---

## Not built in this phase

- **Payout.** `Commission.payout` and `PAID` exist as the Phase K seam and are
  never written here. There is no payout processing and no ledger.
- **Cookie-based anonymous attribution.** See the trade above.
- **Per-click analytics.** A counter on the profile, not a visit table — that
  would be the high-volume infrastructure this phase was told not to build.
- **Fraud detection beyond the stated rules.** Self-referral, duplicate
  attribution, duplicate commission, replayed events and code manipulation are
  covered. Velocity checks, device fingerprinting and collusion detection are
  not, and pretending otherwise would be worse than the gap.
