# Settlement and payout

Phase K. Person 2 (supply and platform side).

This is the only part of the system where a bug moves real money out of the
business. This document records how it is prevented from doing so.

---

## 1. The one rule everything rests on

**A balance is not a number somebody increments. It is the sum of immutable
ledger rows.**

`SettlementLedgerEntry` is the authoritative financial history. `SellerBalance`
is a materialised cache of it, written in the same transaction as the entry it
reflects. If the two ever disagree, the ledger is right and
`settlementService.recomputeBalance()` rebuilds the cache from it.

The alternative — `balance += amount` as the only record — is how money quietly
disappears: a crash between two writes, a retried request, a duplicate event,
and the number is wrong with nothing to reconcile it against. Nobody discovers
it until a seller complains, and by then there is no way to work out what the
right figure was.

`GET /admin/reconciliation` surfaces `balanceDrift` — any seller whose cache
disagrees with their ledger. The test suite asserts it is empty after every
scenario it exercises, including the concurrent ones.

---

## 2. What is immutable, and what is not

The **financial content** of an entry — `amount`, `direction`, `type`,
`payeeType`, `referenceKey` and every reference — can never change. Enforced by
pre-hooks on `save`, `updateOne`, `updateMany` and `findOneAndUpdate`, so both
paths a write can take are closed. There is no delete hook either: entries and
payouts are never removed.

```js
await SettlementLedgerEntry.updateOne({_id}, {$set: {amount: 1}});
// Error: A settlement ledger entry is immutable. Refusing to modify: amount.
//        Record a compensating entry instead.
```

`state` is the one mutable axis, and it is a lifecycle rather than a value:

```
HELD  ->  PAYABLE  ->  PROCESSING  ->  PAID
                            |
                            +-------->  PAYABLE   (payout failed)
```

There is deliberately **no `REVERSED` state**. A refund does not retract an
entry — it writes a compensating DEBIT that nets against the balance. That is
what makes the arithmetic hold in every case without a special path: whether the
seller has been paid or not, the answer is the signed sum of their rows.

---

## 3. The arithmetic

Per seller, per order, all integer paise, `applyRate` (HALF_UP), never a float:

```
gross        = Σ lineSubtotal of that seller's lines        (goods, ex-tax)
discount     = that seller's share of any order-level discount
feeBase      = gross − discount
platformFee  = roundHalfUp(feeBase × feeBasisPoints / 10000)
sellerNet    = feeBase − platformFee
```

`computeSellerShares()` is **pure** — no database, no clock, no configuration
lookup, the rate is passed in — so the money arithmetic is independently
testable, which is the only practical way to be confident about it.

Two rows are written per seller per order:

| Type | Direction | Amount |
| --- | --- | --- |
| `SELLER_EARNING` | CREDIT | `feeBase` |
| `PLATFORM_FEE` | DEBIT | `platformFee` |

Both carry `payeeType: SELLER`. The fee sits on the **seller's** ledger as a
deduction, which is what makes the central invariant hold with no exceptions: a
seller's balance is the signed sum of their own rows, full stop. Platform
revenue is still one query — by entry `type`.

### What is excluded, and why

- **Tax.** `taxAmount` is collected from the customer and remitted onward; the
  marketplace never keeps it and the seller is not credited it. This matches
  what `commission.service.js` already does for affiliate commission, so the two
  money systems agree on what "revenue" means. The figure is carried on the
  entry's metadata so a later phase can account for it without re-deriving
  history.
- **Delivery.** Pays a courier, not a seller.

### Order-level discount: an explicit assumption

The order snapshot records `totals.discountTotal` but **not who funded it** —
there is no promotions domain yet. Settlement allocates it across sellers in
proportion to their gross, using `allocate()` so the parts sum exactly to the
whole.

The alternative — treating every discount as platform-funded — would let
`Σ sellerNet` exceed what the customer paid for merchandise, meaning the
marketplace pays out money it never collected. Between an assumption that can be
corrected and an invariant that cannot, this takes the assumption.

**When a promotions domain defines funding, the split belongs on the order line
and `computeSellerShares` reads it from there instead.**

---

## 4. Settlement never recalculates history

`recordEarningsForOrder` reads `order.items[].lineSubtotal` and nothing else. It
never loads a Product, never asks what something costs today, never recomputes a
price.

`feeBasisPoints` is **snapshotted on every entry**, so raising the platform fee
tomorrow does not retroactively reduce what a seller earned last month. Same
principle as the order's line prices and the commission's rate.

---

## 5. Eligibility: delivery, not payment

An order becomes payable when the **goods arrived** — `ORDER_STATUS.DELIVERED` —
and a settled payment exists to allocate. Not when it was created, not when a
payment was initiated, not when a gateway redirect came back looking successful.

There is deliberately **no `order.paid` subscriber**. A paid order can still be
cancelled, and a seller paid at that point is a seller we would have to chase.
This is stricter than Phase H, which creates a PENDING commission on payment: a
PENDING commission costs nothing to reverse, while a settlement entry that
becomes payable is money on its way out of the door.

The eligibility check lives in the service, not the subscriber, so it holds even
if something else calls it earlier.

### When held earnings become payable

Entries are written `HELD` with a `releaseAt`, and the release sweep
(`releaseDueEntries`) moves them to `PAYABLE` once their **effective release**
has passed. One rule decides it, in `src/domain/sellerEarningsRelease.js`:

```
windowReleaseAt   = replacementWindowEndsAt(order.fulfillment.deliveredAt) + 1 ms + 15 min
                  = 00:15:00.000 IST on delivery date D + 8
effective release = the LATER of
                      - releaseAt (written-at + settlement.sellerHoldDays), and
                      - windowReleaseAt   (retail orders with a deliveredAt only)
```

- **Retail** earnings stay held until the 7-day **replacement window** has fully
  closed (23:59:59.999 IST on D + 7, see `domain/replacementWindow.js`) plus a
  15-minute safety margin. This minimum holds whatever `sellerHoldDays` is set
  to — 0 included, so a retail entry is never written `PAYABLE` at delivery
  while the window is open. A longer configured hold still wins.
- **B2B** orders have no replacement window: the configured hold alone decides,
  and `sellerHoldDays: 0` still writes the entry `PAYABLE` immediately.
- A retail order with no server-recorded `deliveredAt` has no window, so the
  entry's own `releaseAt` decides.
- "Retail" is the replacement service's own predicate (`isRetailOrder`:
  `order.channel !== 'B2B'`), so the two can never disagree.
- Only the server's `fulfillment.deliveredAt` and the server clock are read.

New entries store the effective release as their `releaseAt`. Entries written
before this rule may carry an earlier `releaseAt`; they are protected **at
release time** — the sweep loads each order's channel and `deliveredAt` and
leaves an entry `HELD` (counted in `withheld` and `windowHeld`, with no write to
it) while its effective release is in the future. No ledger amount or date is
changed and no migration is needed. `PAYABLE`, `PROCESSING` and `PAID` entries
are never touched.

An **active replacement request** (anything but `REJECTED` or `COMPLETED`) keeps
that seller's held entries for that order held whatever their dates — see
`docs/REPLACEMENTS_API.md` §9. Once it ends, the entries release on the first
sweep after their effective release. No deduction or adjustment is made for a
replacement of any status, and disputes add no hold.

The seller balance (`GET /vendor/settlements/balance`) reports the held total
split by reason, and every statement line reports its `holdReason` and
`expectedReleaseAt` — see §14.

---

## 6. Idempotency

Every entry's `referenceKey` is UNIQUE and derived from the source event's
identity — never a clock, a counter, or a random value:

```
settlement:order:<orderId>:seller:<sellerId>:earning
settlement:order:<orderId>:seller:<sellerId>:fee
settlement:order:<orderId>:seller:<sellerId>:reversal:<cumulativeRefundedTotal>
```

A replayed event, a retried sweep, or two instances handling the same event all
compute the same string, and the second insert is refused by **MongoDB** — not
by an `if (!existing)` that two concurrent callers would both pass.

The reversal key carries the order's **cumulative refunded total**, which is what
makes partial refunds work: a repeat of the same refund collides, while a
genuinely new partial refund has a larger total and so a new key.

---

## 7. Reversal

A refund writes a **new pair** of entries — a DEBIT against the seller and a
CREDIT returning the platform's fee. The original is never touched, re-stated,
or marked reversed. Editing it would destroy the evidence a seller needs when
their balance drops.

**Proportional and cumulative:**

```
fraction = refundedTotal / grandTotal          (integer basis points)
target   = applyRate(originalNet, fraction)
delta    = target − alreadyReversed            (capped at what remains)
```

25% + 25% + 50% totals 100%, not 50%. Over-reversal is impossible twice over:
`delta` is capped at `originalNet − alreadyReversed`, and the reference key
collides on a repeat.

This is deliberately the same shape `commission.service.js` uses, so the two
money systems reverse consistently.

### Refund after payout — the recoverable debt

If the seller was already paid, the DEBIT lands in PAYABLE and the balance goes
**negative**. That negative *is* the debt of K28: explicit, traceable to the
entry that caused it, and cleared automatically by their next sale.

Money that was already sent is never un-sent. `toSellerJSON()` reports it as
`recoverable` with `available: 0`, so a seller sees "₹500 will be recovered from
your next sales", not "-₹500 available".

---

## 8. Payouts: four mechanisms against paying twice

### 1. The claim is atomic and conditional

```js
{ seller, state: PAYABLE, payout: null }  ->  { state: PROCESSING, payout }
```

Two requests racing: the first matches the rows, the second matches **nothing**.
No read-then-write window. If `modifiedCount` disagrees with what was read, the
claim is abandoned entirely rather than taking a partial set — a payout for
"some of what I saw" is one whose amount nobody can explain.

DEBITs are claimed too. A claw-back sitting in PAYABLE is part of the position,
and a payout that took only the credits would pay out money the seller owes
back. That is why `payoutLine.amount` is signed.

### 2. Claim first, pay second

The claim commits **before** the provider is called — the opposite of the
dispute-refund seam in Phase G, and deliberately so:

- A refund is idempotent at the payment provider, so refunding first is safe.
- A payout is not reliably idempotent unless it carries a key, and the key is
  derived from the payout's `_id`, which does not exist until the row is
  written. Calling the rail first means calling it with no key at all.

Worst case here: a payout stuck in REQUESTED holding money nobody can spend —
visible, recoverable, fixable. The alternative worst case is money leaving the
building with no record of it.

### 3. The provider key is derived, never regenerated

```js
payout.providerIdempotencyKey()   // `seller-payout:<_id>` — a pure function of _id
```

Every retry computes the same string, so a rail that already accepted the
instruction returns the original transfer instead of sending a second. It is not
stored anywhere a code path could "refresh" it.

### 4. UNKNOWN keeps its claim

A provider timeout means the money may or may not have moved. Releasing the
claim lets a second payout send it again; marking it PAID tells a seller they
were paid when they may not have been. So it parks in `UNKNOWN`, the entries
**stay** in PROCESSING, and only `reconcilePayout()` — which asks the provider —
resolves it.

There is no "mark as paid" endpoint. An operator's belief about an unknown
transfer is not evidence, and the two ways of being wrong are paying twice and
never paying at all.

---

## 9. Failure returns the money

A FAILED payout puts its claimed entries back to `PAYABLE` with `payout: null`
and restores the cached balance. Nothing is lost and nothing is double-counted.

Retrying a **FAILED** payout is refused: its funds already went back, so the
retry would send a payout owning nothing. The service says so and points at the
right action — request a new payout, which claims whatever is payable now.
Retrying an **UNKNOWN** one is the correct move and is safe because the provider
key is unchanged.

---

## 10. Bank details are never stored

**The full account number is not persisted. Anywhere. In any form.**

`payoutProfile.service.js` receives it, passes it to the provider's beneficiary
registration, and lets it fall out of scope. What survives:

| Stored | Why it is safe |
| --- | --- |
| `accountHolderName`, `bankName` | Shown on a statement |
| `last4` | Enough to recognise, useless to abuse |
| `ifsc` | A public branch code, printed on cheques |
| `providerBeneficiaryId` | A token, meaningless outside that provider's API |
| `fingerprint` | HMAC under a server secret; one-way |

### Why not encrypt it

This codebase has no key management — no KMS, no envelope encryption, no
rotation, no separation between the key and the data it protects. An
`AES-256-GCM` call with a key from the same `.env` as the database URI produces
something that reads as "encrypted at rest" in a review and falls to anyone who
reaches the environment, a backup, or a heap dump.

Inventing that and calling it secure would be **worse** than not having it, since
it stops the question being asked again. So the security property here is
structural rather than cryptographic: there is nothing in the database to steal.

This is also the shape every real payout rail expects (Razorpay Payouts,
Cashfree and peers), so it is the intended integration, not a workaround.

### The fingerprint is keyed

"Have two payees registered the same bank account?" is a real fraud signal. A
plain SHA-256 of a nine-digit account number is not a safe way to answer it — the
search space is a billion, exhausted in seconds. An HMAC under
`PAYOUT_FINGERPRINT_SECRET` is not reversible without the secret, and the secret
is never in the database beside the values it protects.

Shared destinations are **logged, not blocked**: two payees legitimately sharing
an account happens, and refusing outright would break those cases.

### Destination changes have a cooling-off period

Compromise a login, repoint the bank details, collect the next payout. A change
resets `lastChangedAt`, and payouts to that destination are refused for
`destinationChangeCoolingHours` (default 24) so the real owner has time to
notice.

---

## 11. Configuration

### Policy — `PlatformSetting.settlement`, admin-editable, audited

| Field | Default | Meaning |
| --- | --- | --- |
| `platformFeeBasisPoints` | 1000 (10%) | The platform's commission |
| `sellerHoldDays` | 7 | Hold before earnings become payable. For retail orders the replacement window (7 days + 15 min) is enforced as a minimum whatever this is set to; B2B uses this value alone |
| `minimumPayoutAmount` | 10 000 paise (₹100) | Below this, a transfer costs more than it moves |
| `destinationChangeCoolingHours` | 24 | The account-takeover defence |
| `sellerPayoutRequestsOpen` | true | Whether sellers may self-serve |
| `suspendedSellerPayoutsAllowed` | false | Whether a suspended seller may be paid **by an admin** |

Basis points rather than a percentage float, for the same reason money is paise:
10.5% cannot be represented exactly as a double.

**Changing these is not retroactive** — every entry snapshots the rate it settled
at.

Note on `suspendedSellerPayoutsAllowed`: a suspended seller cannot reach the
self-service route at all, because `requireSellerContext` (Phase B) refuses
anything but an APPROVED account across the whole `/vendor` surface. This
setting governs admin-initiated payouts, which is the only path that reaches a
suspended seller's money.

### Infrastructure — the environment, never the database

| Variable | Required in production |
| --- | --- |
| `PAYOUT_PROVIDER` | yes — the mock is refused outright |
| `PAYOUT_FINGERPRINT_SECRET` | yes |

The rail is named by the **environment**, never by a setting. A payout provider
named by anything an administrator can edit would mean an account compromise
could point payouts at a provider whose `transfer()` always says SUCCEEDED.

**The mock payout provider is refused in production, unconditionally, with no
override flag.** Payments have the same rule, but the consequence here is worse:
a mock payment fails to take money in and a customer notices within minutes; a
mock payout claims to have sent money out and nobody notices until a seller
checks their bank weeks later.

---

## 12. Manual configuration a live deployment needs

1. **Write a payout provider** against
   `src/services/payout/provider.contract.js`, register it in
   `src/services/payout/providers/index.js`, and set `PAYOUT_PROVIDER` to its
   name. There is deliberately no half-written Razorpay module in the tree.
2. **Set `PAYOUT_FINGERPRINT_SECRET`** — `openssl rand -hex 32`.
3. **Review the fee, hold and minimum** in the admin settings screen before the
   first order is delivered. The defaults are placeholders, not commercial
   terms.
4. **Decide the suspended-seller policy** explicitly.
5. **Watch `/admin/reconciliation`.** UNKNOWN payouts hold seller money and do
   not resolve themselves.

---

## 13. There is no manual balance edit

There is no `POST /seller/balance`, no `PATCH /settlements/:id`, no "adjust"
that takes an amount, and no permission that would grant one. An administrator
cannot type "seller balance = ₹50,000" and have it be so.

All financial change comes from a settlement entry, a reversal entry, or a
payout. K51 is expressed as an absence of code, backed by the model's pre-hooks
so even a direct write would fail.

---

## 14. Routes

### Seller — `/api/v1/vendor`

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/settlements/balance` | `SETTLEMENT_READ_OWN` |
| GET | `/settlements`, `/settlements/history` | `SETTLEMENT_READ_OWN` |
| GET | `/payouts`, `/payouts/:id` | `PAYOUT_READ_OWN` |
| POST | `/payouts` | `PAYOUT_REQUEST_OWN` |
| GET · PUT | `/payouts/destination` | `PAYOUT_READ_OWN` · `PAYOUT_REQUEST_OWN` |

#### What the seller sees about held money

`GET /settlements/balance` keeps `balance`, `terms` and `destination`, and adds:

```
hold: {
  total: number,              // net of HELD entries (credits − debits); equals balance.held
  nextReleaseAt: string|null, // ISO; earliest expected release among HELD entries with a date
  byReason: [                 // only reasons that have entries, in this order:
    { reason: 'REPLACEMENT_REQUEST' | 'REPLACEMENT_WINDOW' | 'HOLD_PERIOD',
      amount: number, entries: number, nextReleaseAt: string|null }
  ]
}
terms.replacementWindowDays: 7
terms.releaseMarginMinutes: 15
```

Every statement line (`GET /settlements`, `/settlements/history`) keeps its
fields and adds:

| Field | Value |
| --- | --- |
| `holdReason` | `null` unless the line is `HELD`; else `REPLACEMENT_REQUEST` (an active replacement request on that order for this seller), else `REPLACEMENT_WINDOW` (retail, and the replacement window decides a future release), else `HOLD_PERIOD` |
| `expectedReleaseAt` | ISO or `null`. `null` when not `HELD` or while a replacement request is active (no date until it ends); otherwise the effective release — for an entry written before the window rule, the corrected date |

Both are computed when read (batched, lean lookups of the page's orders and
the seller's active replacement requests). Nothing new is stored.

### Affiliate — `/api/v1/affiliate`

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/payouts/balance` | `PAYOUT_READ_OWN` |
| GET | `/payouts`, `/payouts/history`, `/payouts/:id` | `PAYOUT_READ_OWN` |
| POST | `/payouts` | `PAYOUT_REQUEST_OWN` |
| GET · PUT | `/payouts/destination` | `PAYOUT_READ_OWN` · `PAYOUT_REQUEST_OWN` |

### Admin — `/api/v1/admin`

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/settlements/overview`, `/balances`, `/settlements` | `SETTLEMENT_READ_ANY` |
| POST | `/settlements/sweep` | `PAYOUT_MANAGE` |
| GET | `/payouts`, `/payouts/:id` | `PAYOUT_READ_ANY` |
| POST | `/payouts` | `PAYOUT_MANAGE` |
| POST | `/payouts/:id/retry`, `/cancel` | `PAYOUT_MANAGE` |
| POST | `/payouts/destinations/:id/review` | `PAYOUT_MANAGE` |
| GET | `/affiliates/payouts` | `PAYOUT_READ_ANY` |
| GET | `/reconciliation` | `RECONCILIATION_MANAGE` |
| POST | `/reconciliation/payouts/:id` | `RECONCILIATION_MANAGE` + `PAYOUT_MANAGE` |

No endpoint anywhere accepts an amount, a `sellerId` from a payee, a status, or
a balance. The only thing a payee sends about their own payout is an idempotency
key.

---

## 15. Seller and affiliate money never mix

- A **seller's** balance is the signed sum of `SettlementLedgerEntry` rows.
- An **affiliate's** is derived from `Commission` rows, on demand.

Different collections, different services, never summed. An account that is both
has two balances and two payouts, and neither can pay the other — that falls out
of the data model rather than being enforced by a check somebody could forget.

`Payout` is **one model** with a `payeeType` discriminator, because a seller
payout and an affiliate payout are the same operation: claim payable records,
call a provider with a deterministic key, mark them paid only on success. Two
models would mean two lifecycles, two provider integrations, two reconciliation
screens and two places for the double-payment bug to live — and only one of them
would get the next fix. Phase H had already written `Commission.payout ->
ref: 'Payout'` in anticipation.

There is no separate `PayoutItem` collection: the linkage already exists on both
sides (`SettlementLedgerEntry.payout`, `Commission.payout`) and those
back-references are what the atomic claim writes, so they are authoritative.
`Payout.lines[]` is a snapshot for the record, not a second source of truth.

---

## 16. Phase H's arithmetic is untouched

Phase K adds exactly one thing to the commission lifecycle: `PAYABLE -> PAID`,
and only after a provider says SUCCEEDED. It is written in exactly one place
(`applyProviderOutcome`), so a PAID commission always has a successful payout
behind it.

Attribution, the rate, the basis and the reversal arithmetic all remain Phase
H's. Nothing in `payout.service.js` calculates a commission — it reads
`amount − reversedAmount`, which Phase H computed.

`commission.reverseForOrder` already returned `ALREADY_PAID` without acting for a
PAID commission, leaving the claw-back to this phase. A paid commission that is
later refunded is a compensating entry, not a status flip backwards.

---

## 17. Test coverage

`server/tests/integration/settlement.api.test.js` — 75 specs, ordered by what a
wrong answer costs:

1. Fee arithmetic in isolation: HALF_UP, integer at every rate and amount,
   multi-seller splitting, exact discount allocation, tax excluded.
2. Settlement on delivery only — a paid-but-undelivered order is refused even
   when forced directly through the service.
3. The fee rate snapshot survives a rate change.
4. Ten concurrent settlements of one order produce exactly one allocation.
5. Full, 50%, and cumulative 25%+25%+50% reversals; duplicate events reverse
   nothing further; over-reversal is impossible.
6. Ten concurrent payout requests pay exactly once; two keys cannot both claim.
7. Provider failure returns the money intact; UNKNOWN keeps its claim; retry
   does not pay twice; reconciliation resolves from the provider.
8. Affiliate `PAYABLE -> PAID`, never without a successful payout, concurrent
   claims settle once.
9. No balance-set endpoint; ledger edits and deletes refused at the model.
10. Customer, cross-seller and cross-affiliate access all refused; 404 not 403;
    forged ids and amounts ignored; NoSQL operators neutralised on both layers.
11. Account numbers absent from responses and from the database; beneficiary
    tokens never reach a browser.
12. The cached balance equals the ledger after every operation, including the
    post-payout refund that drives it negative.
