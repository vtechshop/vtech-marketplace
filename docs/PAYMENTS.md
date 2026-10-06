# Payments

Phase E. Owner: **Person 2**.

This document covers what the payment domain guarantees, how to configure a
gateway, and what has deliberately *not* been built.

---

## The one rule

**A browser can never make an order paid.**

Every path to `PAID` goes through a provider check — either
`provider.verifyPayment`, which validates a signature over the amount *this
server stored*, or a webhook whose signature is verified against the raw request
bytes. There is no request field anywhere in the system that sets a payment
status, an amount or a currency. The request schemas in
`modules/customer/payments/payments.validation.js` have nowhere to put one, and
unknown keys are stripped.

---

## Shape of the domain

| Piece | File | What it is |
|---|---|---|
| `Payment` | `models/Payment.js` | One *attempt* to pay for one order. An order may own several. |
| `PaymentEvent` | `models/PaymentEvent.js` | One gateway callback. The unique index on `{provider, eventId}` is the replay guard. |
| `paymentService` | `services/payment.service.js` | All the business rules. Knows nothing about any gateway. |
| Provider contract | `services/payment/provider.contract.js` | The six functions a gateway module must implement. |
| Mock provider | `services/payment/providers/mock.provider.js` | Signed stand-in for development and tests. Refused in production. |

`Order.paymentStatus` stays the order's own summary and is what the order state
machine reads. The `payments` collection is the ledger behind it.

### Why `Payment` is separate from `Order`

Paying can take several tries. A declined card followed by a successful UPI
attempt is two records against one order, each with its own gateway reference
and failure reason. Folding that into `Order` would mean overwriting the record
of the decline — losing exactly the evidence a chargeback needs.

---

## Lifecycle

```
INITIATED ──▶ PENDING ──▶ PAID ──▶ REFUNDED
     │            │
     ├────────────┼──▶ FAILED      (terminal)
     └────────────┴──▶ CANCELLED   (terminal)
```

`FAILED` and `CANCELLED` are terminal on purpose. A retry is a **new** attempt
with its own gateway reference, not a resurrection of the old one — reusing a
declined record would destroy the evidence of the decline.

### What each outcome does to the order and the stock

| Payment outcome | Order status | `Order.paymentStatus` | Inventory |
|---|---|---|---|
| `PAID` | `PAYMENT_PENDING` → `PAYMENT_VERIFIED` → `CONFIRMED` | `VERIFIED` | reservation **committed** |
| `FAILED` | unchanged (`PAYMENT_PENDING`) | `FAILED` | reservation **released** |
| `CANCELLED` | unchanged (`PAYMENT_PENDING`) | `FAILED` | reservation **released** |
| `REFUNDED` (full) | unchanged | `REFUNDED` | unchanged — the goods already moved |

A failed payment leaves the order retryable. The retry re-reserves stock inside
`initiate`, so an order can only ever move toward `CONFIRMED` with stock
actually held behind it.

### What a refund's own state means

A refund has a state of its own, separate from the payment's. A provider reports
it in three words and no others (`REFUND_OUTCOME` in `provider.contract.js`):

| Refund state | Meaning | `Payment.refundedAmount` | Settlement and commission | Counts against what can still be refunded |
|---|---|---|---|---|
| `COMPLETED` | the gateway has processed the refund | increases | **reversed** | yes |
| `PENDING` | the gateway has accepted the request and not yet confirmed it | unchanged | untouched | yes |
| `FAILED` | nothing was refunded | unchanged | untouched | no |

Everything that follows from a refund — the payment and order reading
`REFUNDED`, the seller's settlement reversal, the affiliate's commission
reversal — happens **only when the refund is `COMPLETED`**. A `PENDING` refund
is a request that can still fail.

A pending refund is completed, or failed, by the gateway's own callback about
that refund: the callback is matched on the gateway's refund id and changes the
**same** refund row, never adding a second. A refund that has failed is not
revived by a later message.

For Razorpay: `processed` is `COMPLETED`, `pending` is `PENDING`, `failed` is
`FAILED`, and any state this code has not been taught is `PENDING`.

---

## Transaction boundaries

Gateway calls are network calls to a third party and can take seconds. **They
are never made inside a database transaction.** Every flow is three steps:

1. **short transaction** — write local intent (create the `Payment`, take the
   stock reservation)
2. **no transaction** — talk to the gateway
3. **short transaction** — apply the outcome atomically (`applyOutcome`)

Holding a MongoDB transaction open across step 2 would pin locks for the
duration of someone else's outage.

---

## Idempotency, in three layers

| Layer | Mechanism | What it prevents |
|---|---|---|
| `initiate` | unique index on `{order, idempotencyKey}` + reuse of any live attempt on the order | A double-clicked "Pay now" opening two gateway sessions |
| `verify` | `applyOutcome` re-reads state *inside* the transaction and returns `{changed: false}` when already settled | Two concurrent verifications committing the stock twice |
| webhook | unique `PaymentEvent` insert **before** processing | A redelivered callback committing the stock twice |

The webhook guard is a unique index rather than an `if (alreadySeen)` check
because two copies of the same callback can arrive concurrently on two
instances, and both would read "not seen yet" before either wrote. An insert
that violates a unique index is decided by the database, once, for all callers.

**Refunds** carry a fourth layer: `idempotencyKey` is *required*, and the same
key returns the refund it already made rather than issuing a second.

---

## Webhook security

`POST /api/v1/payments/webhook/:provider` is the only unauthenticated write
surface in the application. What replaces authentication:

1. **Signature over the raw bytes.** `app.js` captures `req.rawBody` for this
   path only. Re-serialising parsed JSON changes key order and number
   formatting, so a check against the parsed object would fail on valid
   requests — and invite someone to "fix" it into verifying nothing.
2. **Constant-time comparison.** `===` on a signature leaks how many leading
   bytes were right, through timing.
3. **Replay protection.** See the table above.
4. **Amount re-check.** A signed callback reporting a different amount fails the
   payment rather than confirming it. Being signed does not make a callback more
   trusted than a browser about *how much* was paid.
5. **Its own rate limit.** `webhookLimiter`, 120/minute per address.

It returns **200** for a duplicate delivery and for an event about an unknown
payment. Gateways retry non-2xx responses, sometimes for days; answering 500 to
a callback that can never succeed turns one bad event into a load problem. Bad
signatures still return **401**, with no detail about which half of the forgery
was wrong.

---

## Configuring a gateway

```bash
PAYMENT_PROVIDER=mock          # `mock` is refused in production
PAYMENT_WEBHOOK_SECRET=        # REQUIRED in production, min 16 chars
PAYMENT_MOCK_CHECKOUT_URL=     # optional hosted checkout page
PAYMENT_ATTEMPT_TTL_MINUTES=15 # how long an attempt may hold its stock

# Razorpay, when PAYMENT_PROVIDER=razorpay
PAYMENT_KEY_ID=                # REQUIRED for that provider
PAYMENT_KEY_SECRET=            # REQUIRED for that provider
PROVIDER_SANDBOX_VERIFIED=     # must contain `payment`, or production will not boot
```

### Adding a real provider

1. Write `services/payment/providers/<name>.provider.js` implementing every
   function in `provider.contract.js`.
2. Register it in `services/payment/providers/index.js`.
3. Add its credentials to `config/env.js` — the only file that reads
   `process.env`.
4. Set `PAYMENT_PROVIDER=<name>`.

No business logic changes. That is the point of the abstraction.

### `razorpay.provider.js` — written, NOT yet verified

The repository previously said there was deliberately no half-written Razorpay
module in it, because an unfinished integration that looks finished is how a
system ends up confirming orders nobody paid for.

The adapter now exists and is complete. **The principle was not dropped — it was
given teeth.** It has never exchanged a byte with Razorpay, and
`config/productionSafety.js` REFUSES TO BOOT production with
`PAYMENT_PROVIDER=razorpay` unless `PROVIDER_SANDBOX_VERIFIED` contains
`payment`. Setting that flag is a human attestation that somebody watched the
adapter work against the sandbox. **Do not set it because the tests are green.**

What the tests do and do not prove:

| Proven by `paymentProvider.api.test.js` (42 specs) | NOT proven |
|---|---|
| the checkout HMAC is computed over `order_id\|payment_id` with the API secret | that Razorpay's sandbox sends the fields this code reads |
| the webhook HMAC is computed over the raw body with the *webhook* secret | that the signature header arrives in the case this code expects |
| a signature valid for a *different* order is refused | that the error body nests where this code looks |
| the browser's claimed amount is ignored; only the gateway's answer is used | |
| `authorized` is PENDING, never PAID — a hold is not a capture | |
| a timeout after a valid signature is PENDING, never FAILED | |
| a refund retry carries the *same* idempotency key | |
| no credential reaches a log or a telemetry event | |

A unit test asserts an adapter against the same assumption the adapter was built
on. That is why the sandbox gate exists and why it cannot be replaced by more
tests.

### The two signatures, which are not the same

The classic Razorpay integration error, and both are handled separately:

| | Signed over | Keyed by | Arrives in |
|---|---|---|---|
| Checkout | `${order_id}\|${payment_id}` | `PAYMENT_KEY_SECRET` | the browser's verify call |
| Webhook | the raw request body | `PAYMENT_WEBHOOK_SECRET` | `x-razorpay-signature` |

Using one secret for the other's check accepts nothing, which fails closed —
but it fails closed *silently*, so nobody can pay and the logs show valid
requests being refused.

### The mock provider is not a fake gateway

It does not mimic any real gateway's field names, endpoints or signature scheme
— a plausible-looking fake invites someone to point it at a live key and believe
money moved. Every identifier it issues is prefixed `mock_`.

It still verifies signatures. The temptation with a mock is to let it return
`{verified: true}`, which would make every security test in this phase
meaningless. Instead it requires an HMAC over the payment id, amount, currency
and outcome, keyed by a secret the browser does not have — structurally the same
check a real gateway's signature gets. Holding the secret is what makes you the
gateway.

With no `PAYMENT_WEBHOOK_SECRET` set, the mock generates a **random
per-process** secret rather than using a hard-coded default, because a default
credential is a credential that eventually ships.

---

## API

### Customer — `/api/v1/customer/payments`

| Method | Path | Permission |
|---|---|---|
| `GET` | `/` | `PAYMENT_READ_OWN` |
| `POST` | `/` | `PAYMENT_INITIATE` |
| `GET` | `/:paymentId` | `PAYMENT_READ_OWN` |
| `POST` | `/:paymentId/verify` | `PAYMENT_INITIATE` |
| `POST` | `/:paymentId/cancel` | `PAYMENT_INITIATE` |

`POST /customer/orders/:orderId/payment/initiate` is the same operation reached
from an order screen. Both call the one service.

Ownership is structural: no handler reads a customer id from the request, and
another customer's payment answers **404, not 403** — a 403 confirms the id
exists.

### Admin — `/api/v1/admin/payments`

| Method | Path | Permission |
|---|---|---|
| `GET` | `/` | `PAYMENT_REFUND` |
| `GET` | `/:paymentId` | `PAYMENT_REFUND` |
| `POST` | `/:paymentId/refund` | `PAYMENT_REFUND` |

Refunds are administrative because money leaving the business is not a decision
for the party who receives it. An admin still cannot set a status or an amount:
`refund` recomputes the refundable balance from the stored paid amount inside a
transaction and refuses anything above it.

### Gateway — `/api/v1/payments/webhook/:provider`

Unauthenticated, signature-verified. See above.

---

## Invariants the test suite proves

- A success claim with no signature, a forged signature, or a signature minted
  for a different amount all fail, and release the stock.
- Verifying twice — sequentially or concurrently — commits the stock **once**.
- A webhook redelivered twice, concurrently, commits the stock **once**.
- A webhook and a browser verification racing commit the stock **once**.
- Failing twice releases the stock **once**.
- A refund can never exceed the amount paid, including across partial refunds.
- A pending refund holds its amount: the same money cannot be requested twice.
- Only a completed refund reverses a seller's settlement or an affiliate's
  commission, and it does so once however many times the gateway says so.
- The same refund key never pays twice, including concurrently.
- Customers cannot read, verify or refund another customer's payment; vendors
  and customers cannot refund at all.
- `onHand = available + reserved` holds after every commit.

---

## Not built in this phase

- Settlement, payout and the seller ledger (Phase K).
- Refund *requests* from customers — refunds are issued administratively; a
  customer-facing return/dispute flow lands with Phase G.
- A gateway integration anybody has watched work. The Razorpay adapter is
  written and tested; it is not sandbox-verified, and the boot gate enforces
  that distinction.
- COD. The method exists in the vocabulary but no provider supports it, and a
  cash flow needs a fulfilment-side collection step that does not exist yet.
