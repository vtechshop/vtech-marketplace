# B2B order fulfilment

Phase G. Two-sided: **Person 2** owns `Shipment` and the fulfilment service (the
seller dispatches); **Person 1** owns `Dispute` (the buyer opens it).

---

## The flow

```
Accepted quotation ──▶ Order (channel B2B, PAYMENT_PENDING)
                          │
              Payment ────┤  Phase E verifies ──▶ CONFIRMED
                          │                       stock COMMITTED
                          ▼
                     PROCESSING ──▶ PACKED ──▶ READY_TO_SHIP
                          │                          │
                          │                     Shipment created
                          │                          │
                          │                     markShipped ──▶ SHIPPED
                          ▼                                        │
                     CANCELLED                            IN_TRANSIT
                  (stock back, refund)                            │
                                                             DELIVERED
                                                          ┌───────┴────────┐
                                                REFUND_REQUESTED      DISPUTED
```

---

## No new order model, and no widened edges

`Order` with `channel: 'B2B'` carries the whole lifecycle. Phase G added a
`fulfillment` summary block, a `dispute` reference, `statusBeforeDispute` and a
`refundedAmount` cache — additively, on a model that was never frozen.

**Where the spec's lifecycle skips a state this project already has, the service
walks the existing edges rather than adding a shortcut:**

| Operation | Walk |
|---|---|
| Mark ready to ship | `PROCESSING → PACKED → READY_TO_SHIP` |
| Confirm delivery (order) | `SHIPPED → IN_TRANSIT → DELIVERED` |
| Confirm delivery (shipment) | `PICKED_UP → IN_TRANSIT → DELIVERED` |

Every one of those edges already existed. Travelling them keeps `statusHistory`
an honest record instead of a set of jumps, and leaves the table unchanged for
the B2C flow and the payment service that also read it.

### What Phase G *did* add to the table

- **`REFUND_REQUESTED`** — cancelling stops an order that has not happened yet;
  refunding unwinds one that has. Collapsing them would let a delivered order be
  "cancelled" and its stock silently put back on the shelf.
- **Inbound edges for `DISPUTED`**. It had none: a state nothing can enter is a
  state that does not exist.

---

## The inventory decision that matters most

There are now **three** distinct reversals, and using the wrong one invents or
destroys stock:

| Operation | Reverses | Arithmetic |
|---|---|---|
| `releaseReservation` | a HOLD | `reserved −= q`, `available += q`; `onHand` never moved |
| `commitReservation` | — (consumes) | `reserved −= q`, `onHand −= q` |
| `restockForOrder` **(new in G)** | a COMMIT | `onHand += q`, `available += q` |

Cancelling an **unpaid** order releases. Cancelling a **paid** order restocks,
because payment already committed the reservation and the units had left the
shelf. Calling `releaseReservation` on a committed reservation would put units
into `available` that `onHand` no longer accounts for — inventing stock out of a
refund.

The reservation status records which happened: `RELEASED` vs `RESTOCKED`. One
status for both would make the counters unauditable.

All three no-op unless the reservation is in the matching state, so double
release, double commit and double restock are impossible from either end.

---

## Idempotency, per operation

| Operation | Mechanism |
|---|---|
| `startProcessing`, `markReadyToShip` | conditional `updateOne` filtered on the current status — one winner, decided in the database |
| `createShipment` | unique index `{order, idempotencyKey}` |
| `markShipped` | `dispatchedAt` guard + conditional order update |
| `confirmDelivery` | re-read and re-check inside the transaction |
| `cancelB2BOrder` | conditional claim; the loser reads the winner's result |
| refunds | delegated to Phase E, keyed `order:<id>:cancel` |
| `openDispute` | partial unique index `one_live_dispute_per_order` |

**A repeat is never an error.** Every one of these returns `{ changed: false }`
and the current state, because a double-clicked "Mark shipped" is not a mistake
the user should be told off for.

### A transaction-safety fix that came out of this phase

`session.withTransaction` **retries its callback** on a transient write
conflict. A Mongoose document loaded *outside* the session has had its modified
paths cleared by the first, aborted `save()` — so the retry saves nothing and
commits an empty transaction.

This was a latent Phase F bug (`submitQuotation` intermittently left a quotation
`DRAFT` while the response said `SUBMITTED`) that Phase G's concurrency
surfaced. Every transactional path in `quotation.service.js`,
`fulfillment.service.js` and `dispute.service.js` now **re-reads inside the
session**, which is what `withTransaction` requires of a callback it may run
more than once.

---

## Cancellation rules

| Order state | Buyer | Supplier |
|---|---|---|
| `PENDING`, `PAYMENT_PENDING` | cancel, stock released | — |
| `CONFIRMED`, `PROCESSING` | cancel, stock **restocked** + refund | same |
| `PACKED`, `READY_TO_SHIP` | refused | refused |
| `SHIPPED`, `IN_TRANSIT` | refused → open a dispute | refused |
| `DELIVERED` | refused → request a refund or dispute | refused |

The **B2C rule is unchanged**: `orderService.CUSTOMER_CANCELLABLE` still stops at
`PAYMENT_PENDING`. The wider B2B rule lives in `fulfillmentService`, separately,
because a wholesale order carries a negotiated commitment that a retail basket
does not.

**The server decides.** The API returns `canCancel` / `canConfirmDelivery` /
`canRequestRefund` / `canDispute` so the UI does not offer a refused action, but
every action re-checks. The flags are an affordance, not the check.

---

## Refunds

Phase G creates **no second refund system**. `refundOrder` reads the amount from
the stored `Payment` — which was itself written from the order total — and calls
`paymentService.refund` with a key derived from the order. A retried
cancellation resolves to the refund Phase E already made.

`requestRefund` on a delivered order **moves no money**. It records a request and
moves the order to `REFUND_REQUESTED`. A refund that fired automatically on
request would make "request a refund" the cheapest way to steal a pallet.

The buyer's `amount` field on that request is a **claim**, recorded and never
paid from.

---

## Shipments

A separate collection, because a wholesale order routinely ships in parts, and
carrier + tracking reference belong to a *consignment*, not an order. Partial
shipments are validated against what previous consignments already carried, so
600 units cannot be shipped against a 500-unit order.

**Creating a shipment does not dispatch it.** A supplier books a carrier before
the pallet moves; collapsing the two would make the buyer's "dispatched" date a
lie. Dispatch requires both a carrier and a tracking reference — a "shipped"
order the buyer cannot trace is worse than one still marked ready, because it
stops them asking.

**There is no carrier integration.** Every tracking event carries
`source: 'MANUAL'`, and the buyer's UI says the reference was entered by the
supplier. Corrections **append** (`recordTrackingEvent`) rather than rewriting —
a mistake and its correction both stay in the record.

---

## Disputes

Raised only from `SHIPPED` onward: before goods move, the remedy is
cancellation, and offering both would let a buyer escalate something they could
simply undo. Opening one freezes the order at `DISPUTED` and records
`statusBeforeDispute`, so a rejected dispute puts it back rather than guessing.

**A dispute moves no money.** `resolution.refundAmount` is recorded when an
administrator decides (Phase J), and `disputeService.resolve()` — the seam —
records the decision without calling `paymentService.refund` itself, so the
audit trail and the ledger cannot disagree about who authorised it.

Evidence is stored as a Cloudinary `publicId` in `FOLDERS.DISPUTE_EVIDENCE`
(ALWAYS_PRIVATE). `Dispute.evidence` has **no `url` field at all**, not a
nullable one. `signEvidence` establishes participation *before* minting a URL.

---

## API

### Buyer — `/api/v1/customer/b2b`

| Method | Path | Permission |
|---|---|---|
| `GET` | `/orders`, `/orders/:id`, `/orders/:id/shipments/:shipmentId` | `ORDER_READ_OWN` |
| `POST` | `/orders/:id/cancel`, `/confirm-delivery`, `/refund-request` | `ORDER_READ_OWN` + `B2B_ORDER_PLACE` |
| `GET`/`POST` | `/disputes`, `/disputes/:id`, `/responses`, `/withdraw` | as above |
| `GET` | `/disputes/:id/evidence/:evidenceId` | `ORDER_READ_OWN` |

### Supplier — `/api/v1/vendor/b2b`

Guarded by `requireSellerContext` (approved sellers only), then:

| Method | Path | Permission |
|---|---|---|
| `GET` | `/orders`, `/orders/:id` | `B2B_ORDER_MANAGE` |
| `POST` | `/orders/:id/process`, `/ready-to-ship`, `/cancel`, `/confirm-delivery` | `B2B_ORDER_MANAGE` |
| `POST` | `/orders/:id/shipments`, `/ship`, `/events` | `B2B_ORDER_MANAGE` + `SHIPMENT_MANAGE` |
| `GET`/`POST` | `/disputes`, `/disputes/:id`, `/responses` | `B2B_DISPUTE_RESPOND` |

`SHIPMENT_MANAGE` is separate because a warehouse account that packs and ships is
not necessarily one that may cancel an order and trigger a refund.

Ownership is structural throughout: no route reads a buyer or seller id, and
everything unauthorized answers **404, never 403**.

---

## Invariants the test suite proves

- `onHand = available + reserved`, and all three ≥ 0, after **every** path
  including the payment-versus-cancellation race.
- Cancelling a paid order restocks **once**, concurrently or repeatedly.
- The same shipment key never creates two consignments, concurrently or not.
- A line cannot be over-shipped across two consignments.
- Dispatch is refused without a carrier and a tracking reference.
- Delivery confirmation is idempotent and records one transition.
- One live dispute per order, concurrently or not.
- A dispute never refunds by itself.
- Withdrawing a dispute restores the order to `statusBeforeDispute`, not a guess.
- Competitors and other buyers get 404 on read, act, and dispute.
- A client-supplied `sellerId`, `status` or refund `amount` is ignored.
- Every stored fulfilment amount is an exact integer of paise.

---

## Not built in this phase

- **Evidence and attachment upload endpoints.** Storage, privacy rules, models
  and the signing endpoints all exist and are tested; the multipart upload route
  lands with the media work. Until it does, a chat message and a dispute carry
  words only: a `publicId` sent by a client is refused, because the server can
  only vouch for an asset it stored itself. A reference already on a record is
  signed only if it points into its own private folder.
- **Administrative dispute resolution.** `disputeService.resolve()` exists as the
  seam and is not reachable from any Phase G route — Phase J.
- **Carrier integration.** Deliberate; see above.
- **Returns logistics.** `RETURNED` is in the table and reachable, but no return
  label, pickup or inspection workflow exists.
