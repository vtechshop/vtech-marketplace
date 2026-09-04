# Sponsored ads

Phase I. Owner: **Person 2**.

---

## Sponsor is not a role

There is no sponsor account and no sponsor login. A campaign belongs to a
`SellerProfile`, and an authorised vendor user manages it with
`SPONSORSHIP_MANAGE` — a permission the `VENDOR` bundle already carried. An
administrator moderates it with `SPONSORSHIP_MODERATE`, which appears only in
the `ADMIN` row.

Adding a role would have meant a second identity for the same business, which
this codebase has refused since Phase B.

---

## This is not a second product system

A campaign holds a **reference** to a product and nothing else about it — no
name, no price, no copy of the listing. `Product.js` is frozen and gains no
sponsorship field.

Everything a served ad shows is read from the product through the ordinary DTO
**at serve time**, which is what makes it impossible for a campaign to keep
showing a listing the seller has since unpublished.

---

## The budget invariant

```
budget = spend + remainingBudget
```

`remainingBudget` is **stored, not derived**, because it is the field the atomic
charge matches on — exactly the arrangement `Inventory.available` uses:

```js
updateOne(
  { _id, status: ACTIVE, remainingBudget: { $gte: charge }, endAt: { $gt: now } },
  { $inc: { spend: +charge, remainingBudget: -charge } },
)
```

One conditional operation. `matchedCount === 0` means the budget could not cover
it. There is no read, no arithmetic in application code, and no window between
deciding and writing. **Ten concurrent clicks against a budget for three charge
exactly three times** — that is the assertion this phase exists for.

Money is integer paise throughout: `budget`, `spend`, `remainingBudget`,
`bidAmount`. CTR is derived on read in integer **basis points** and never
stored — a stored ratio is a number that can disagree with its own inputs.

---

## The placement token, and why it exists

The obvious design is `POST /ads/click { campaignId }`. That is a button on a
public page that lets any visitor spend a competitor's advertising budget as
fast as they can send requests.

So every served ad carries a **signed token**: an HMAC over
`campaignId|productId|placementId|expiry`. To report an event you return the
token; the server verifies the signature, checks the expiry, and derives the
event id as `<placementId>:<type>`.

| Consequence | Why it matters |
|---|---|
| You cannot report an event for a placement you were never served | No budget draining |
| You cannot choose the event id | No forging a fresh id past the replay guard |
| A captured token expires | Not a standing licence to spend |

The unique index `{campaign, eventId}` on `AdEvent` is the replay guard, and
**every charge inserts the event before it touches the budget** — the same
insert-first discipline `PaymentEvent` uses, for the same reason.

---

## Eligibility is checked three times

Each catches a different failure:

| When | Catches |
|---|---|
| **Creation** | targeting somebody else's product, or an unpublished one |
| **Approval** | the product was unpublished while the campaign sat in the queue |
| **Serve time** | the product is unpublished, or the seller suspended, **right now** |

The last one is the one that matters. A campaign is a pointer, and the thing it
points at can change underneath it at any moment. A campaign approved last week
knows nothing about a suspension an hour ago.

Serving uses the **same** `productService.buildVisibilityFilter` the organic
catalogue uses, so a sponsored placement can never show a product an organic
query would hide.

---

## Expiry is checked in the request path

`isServable()` re-checks the clock on every selection. A campaign still marked
`ACTIVE` but past its `endAt` **does not serve**, whether or not the sweep has
run. `expireElapsed()` and `activateDue()` are housekeeping that keep the
reported status honest — they are not the rule.

---

## Organic results are never touched

`selectForListing` returns sponsored entries in **their own array**. It does not
reorder, reweight or filter the organic listing, and `catalog.service.js` is
unchanged.

On the client, `SponsoredStrip` is a separate labelled row above the grid, with
a "Sponsored" badge on **every card** — not only in the heading, so a card that
gets screenshotted still says what it is. A sponsored result slipped into an
organic grid looks like a ranking; it is a payment, and the difference between
disclosure and a dark pattern costs nothing to get right.

---

## Selection is deterministic

Ordered by **bid descending, then creation time ascending**. The same request
against the same data returns the same ads in the same order — no
randomisation, no rotation, no hidden weighting. At most one placement per
product and one per seller, or a single well-funded advertiser fills every slot
and the page stops being a catalogue.

`ADS_MAX_SLOTS` is a hard ceiling, so a configuration mistake cannot turn a
listing page into an ad board.

---

## What a served ad exposes

The public product DTO (channel-scoped, so `b2b` is `null`), `isSponsored: true`,
and the signed placement. **Nothing else** — no budget, no spend, no bid, no
targeting rule, no campaign document. A competitor cannot read anybody's
advertising strategy off the storefront, and a wholesale price cannot leak into
a retail placement.

---

## Lifecycle

```
DRAFT ──▶ SUBMITTED ──▶ APPROVED ──▶ ACTIVE ⇄ PAUSED
   ▲           │            │           │        │
   └── REJECTED┘            └───────────┴────────┴──▶ ENDED
```

`APPROVED` and `ACTIVE` are different states on purpose. Approved on Monday for
a Friday start is `APPROVED` all week; collapsing them would mean either serving
early or having no way to say "yes, but not yet".

A **rejected** campaign returns to `DRAFT` so the seller can fix a typo rather
than rebuild from scratch; the rejection reason stays on the record.

`ENDED` is terminal in every direction. There is **no separate
BUDGET_EXHAUSTED state** — a campaign that runs out of money is `ENDED` with
`endReason: 'BUDGET_EXHAUSTED'`. The outcome is identical and a second terminal
state would double every "is this finished?" check in the codebase.

A campaign ends automatically when what remains cannot pay for **one more
event** — leaving it `ACTIVE` with less than a bid in it would mean serving an
ad that can never be charged for.

---

## Idempotency

| Operation | Mechanism |
|---|---|
| Submit, approve, pause, resume, end | conditional `updateOne` filtered on the current status |
| Impression / click | unique index `{campaign, eventId}`; the id comes from the signed token |
| Charge | the atomic conditional update above |

A repeat is never an error: it returns the current state.

---

## Configuration

```bash
ADS_PLACEMENT_SECRET=       # REQUIRED in production; min 16 chars
ADS_PLACEMENT_TTL_SECONDS=900
ADS_MAX_SLOTS=3
```

Development generates a random per-process secret rather than falling back to a
constant — a hard-coded default is a credential that eventually ships, and this
one authorises spending.

---

## API

### Public — `/api/v1/ads`

| Method | Path | Notes |
|---|---|---|
| `GET` | `/sponsored` | placements, separate from the catalogue |
| `POST` | `/events` | takes a **signed placement**, not a campaign id; rate limited |

### Vendor — `/api/v1/vendor/ads`

`requireSellerContext` + `SPONSORSHIP_MANAGE`. Campaigns, submit, pause, resume,
end, reopen, report. Ownership is structural: a competitor's campaign answers
**404, not 403**.

### Admin — `/api/v1/admin/ads`

`SPONSORSHIP_MODERATE`. List, inspect, approve, reject, pause, end.

A moderator **cannot** change a budget, a bid or a spend — there is no endpoint
and no field. Approval is a decision about whether a campaign may run, not an
opportunity to rewrite its terms.

---

## Invariants the test suite proves

- Ten concurrent clicks against a budget for three charge **exactly three**.
- Two clicks against the last unit of budget charge **one**.
- `spend + remainingBudget === budget`, always; neither ever negative.
- A replayed placement charges once, sequentially and concurrently.
- A forged or tampered signature is refused (401) and charges nothing.
- A client cannot choose the event id.
- A campaign ends when its budget cannot pay another click, and stops serving.
- A campaign past `endAt` does not serve even while marked `ACTIVE`.
- Serving stops the moment the product is unpublished or the seller suspended.
- Approval re-checks eligibility and refuses a since-unpublished product.
- A seller cannot sponsor another seller's product.
- No wholesale price, budget, spend or bid appears in a public ad response.
- The organic catalogue carries no `isSponsored` or `placement` key.
- `Product` gains no sponsorship field; no `sponsoredproducts` collection exists.
- A vendor cannot reach admin endpoints; a customer and an affiliate cannot
  reach either.

---

## Not built in this phase

- **A real auction.** Selection is a deterministic bid sort. No pacing, no
  quality score, no reserve price, no second-price billing.
- **CPM billing.** The vocabulary exists so the pricing branch has one home;
  the service refuses to charge it, because charging per thousand impressions
  needs an accumulator this phase does not build, and charging per impression
  instead would cost advertisers a thousand times what they agreed.
- **B2B placement.** A wholesale ad would have to expose a wholesale price to be
  worth buying, and the public catalogue must never carry one.
- **Demographic or behavioural targeting, and any form of fingerprinting.** No
  viewer, session, IP, user agent or referrer is recorded anywhere in this
  domain. An ad event records that a placement was seen and what it cost — not
  who did it.
- **Fraud detection beyond the stated guards.** Signed placements, replay
  protection, atomic spend and eligibility re-checks are covered. Click-farm
  detection, velocity analysis and collusion detection are not, and pretending
  otherwise would be worse than the gap.
