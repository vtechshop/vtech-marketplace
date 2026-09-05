# Production gap audit — Phases 8–12

Written **before any code changed**, as instructed.

---

## 0. The constraint that shapes everything below

Phases 8, 9 and 10 ask for *real* payment, email and payout providers.

I can write those adapters correctly against each vendor's published API. What
I cannot do, in this environment, is the half that makes them real:

- I have no Razorpay, Resend or RazorpayX credentials
- I cannot reach a sandbox
- I have therefore never seen a real signature, a real webhook body, a real
  error payload, or a real rate-limit response from any of them

This repository already has a position on exactly that situation, written into
`services/payment/providers/index.js` and repeated in `docs/PAYMENTS.md`:

> There is deliberately no half-written Razorpay or Stripe module in this
> directory. An unfinished integration that looks finished is how a system ends
> up confirming orders nobody paid for; when a real gateway is contracted, it
> gets written against real credentials and real sandbox responses.

That position is correct and I am not going to quietly abandon it to close a
checklist item. **An adapter that has never exchanged a byte with the vendor is
not a verified integration**, no matter how carefully it is written or how many
unit tests it has.

### What I will do instead

1. **Write the adapters properly** — real HTTP, real HMAC verification, real
   error classification, real timeouts, idempotency passed through. Not
   sketches.
2. **Test them exhaustively through an injected HTTP transport.** Every branch
   the adapter owns — signing, verification, replay, classification, timeout,
   idempotency — is genuinely proven. What is *not* proven is that the vendor
   behaves the way the adapter assumes.
3. **Add a `PROVIDER_SANDBOX_VERIFIED` boot gate.** Production refuses to start
   on a live provider that a human has not ticked off after watching it work
   against the vendor's sandbox. This converts "unverified" from a fact buried
   in a document into a fact the process enforces.
4. **Report the verdict honestly at the end.**

The rules in the brief say: *"Do not claim READY if: payment provider not
real."* I intend to hold myself to that. The expected outcome of this work is a
platform that is **one afternoon of sandbox testing away from ready**, with that
afternoon named precisely — not a platform I have declared ready on paper.

---

## 1. Provider rails — current state

| Rail | Contract | Registered providers | Production behaviour today |
|---|---|---|---|
| Payment | `payment/provider.contract.js` — 6 functions | `mock` only | **Refused.** `getProvider` throws in production |
| Email | `notification/provider.contract.js` — `send`, optional `verify` | `mock` only | **Refused** |
| Payout | `payout/provider.contract.js` — 5 functions | `mock` only | **Refused** |
| Push | `notification/push.contract.js` | `mock`, **`expo`** | Works |
| Telemetry | `observability/telemetry.contract.js` | `noop`, `console`, `memory` | Works |

### The important finding: the pattern is already proven

`services/notification/pushProviders/expo.provider.js` is a **real network
provider that already ships** — `fetch`, `AbortController` timeout, an
`Idempotency-Key` header derived from the delivery id, 429/5xx classified as
transient, 4xx classified as permanent, invalid-token cleanup.

So Phases 8–10 are not new architecture. They are three more modules following a
pattern this repository already runs in production, against contracts that
already exist and already have their failure policy written down.

That materially lowers the risk. It does not remove the sandbox gap.

### What the contracts already forbid, which I must not violate

- a provider must never decide an amount, a recipient or an eligibility
- a provider must never generate its own idempotency key
- a provider must never return SENT/SUCCEEDED/verified unless the vendor
  actually confirmed it
- a provider must never log, echo or return a key, a signature, a full account
  number or a message body
- a provider must not throw for an ordinary business failure — those are
  results, and returning them as results is what lets the service classify them

---

## 2. Phase 8 — payment: what exists, what is missing

**Audited:** `payment.service.js` (949 lines), `payment/providers/`,
`webhook.routes.js`, `models/Payment.js`, `models/PaymentEvent.js`.

### Already built and proven — must not be touched

| Requirement from the brief | State |
|---|---|
| Never trust client success response | **Done.** No request schema anywhere can carry a status, amount or currency; unknown keys are stripped |
| Webhook signature mandatory | **Done.** `handleWebhook` verifies before anything else and throws 401 |
| Replay protection | **Done.** Unique index on `{provider, eventId}`, inserted *before* processing — decided by the database, not by an `if` |
| Idempotency key mandatory | **Done.** Unique `{order, idempotencyKey}` on initiate; required on refund |
| Amount validation against stored Payment | **Done**, on both the verify path and the webhook path |
| Gateway calls outside transactions | **Done.** Three-step flow, documented in `docs/PAYMENTS.md` |

The lifecycle, the idempotency layers and the webhook guards are complete. **The
only thing missing is a provider module.** That is a genuinely narrow gap, and
it is narrow because the abstraction was built correctly the first time.

### Gap

- `razorpay.provider.js` does not exist
- `PAYMENT_KEY_ID` / `PAYMENT_KEY_SECRET` are not in `config/env.js`
- no HTTP client, no shared timeout wrapper for outbound provider calls

---

## 3. Phase 9 — email: what exists, what is missing

**Audited:** `notificationDelivery.service.js`, `notification/providers/`,
`models/NotificationDelivery.js`.

The delivery machinery is complete and is more careful than most: a real queue
with `PENDING → PROCESSING → SENT / RETRYING / PERMANENTLY_FAILED / UNKNOWN`,
lease-based claiming, bounded attempts, a retry schedule, and a documented
refusal to guess when a provider does not answer.

`SENT` is already only written on an actual provider success — the contract says
so and the service enforces it.

### Gap

- `resend.provider.js` does not exist
- `EMAIL_API_KEY` is not in `config/env.js`

---

## 4. Phase 10 — payout: what exists, what is missing

**Audited:** `payout.service.js`, `payout/providers/`, `settlement.service.js`,
`models/Payout.js`, `models/PayoutProfile.js`.

| Requirement from the brief | State |
|---|---|
| Claim before provider call | **Done** |
| Never double payout | **Done** — idempotency key derived from the payout id, unchanged across retries |
| Keep idempotency key unchanged | **Done** |
| Unknown status must not auto-retry | **Done** — `UNKNOWN` is terminal until a human or reconciliation resolves it |
| Bank details never stored | **Done** — a keyed fingerprint is stored, never the account number |

### Gap

- no real payout adapter
- `PAYOUT_KEY_ID` / `PAYOUT_KEY_SECRET` / `PAYOUT_ACCOUNT_NUMBER` not in
  `config/env.js`

---

## 5. Phase 11 — hardening: findings

### 5.1 `AuditLog` circular JSON — **CONFIRMED, P2**

`services/auditLog.service.js:74`

```js
if (JSON.stringify(a) === JSON.stringify(b)) continue;
```

`JSON.stringify` throws `TypeError: Converting circular structure to JSON`.
`diff()` is called from **19 sites**, and a throw there propagates out of
`recordAudit` — so the audit entry is lost for the one class of change most
likely to carry a rich object. Already observed on
`NOTIFICATION_PREFERENCE_CHANGED`.

It is also a **comparison** bug independent of cycles: `JSON.stringify` is
key-order sensitive, so `{a:1,b:2}` and `{b:2,a:1}` compare as different and
produce a spurious "changed" entry.

Phase 7 already built the tool for this — `observability/redact.js` handles
cycles, depth, secrets and Mongoose documents. The fix is a shared safe-stringify
built on it, not a second implementation.

### 5.2 Request size limits — **already present**

`1mb` on JSON and urlencoded; uploads capped by `MAX_UPLOAD_SIZE_MB` (default 5)
with a 10-file ceiling. Nothing to do.

### 5.3 API timeout protection — **MISSING, P2**

`server.js` configures no `requestTimeout`, `headersTimeout` or
`keepAliveTimeout`. Node 18+ defaults give a 300s request timeout, which is far
too generous: a slow-loris style client, or simply a request stuck on a hung
outbound call, holds a connection and its memory for five minutes.

`keepAliveTimeout` also matters behind Render's proxy — if the app's keep-alive
is shorter than the proxy's, the proxy reuses a socket the app is closing and
the client sees a sporadic 502.

### 5.4 Provider timeout wrapper — **MISSING as a shared utility, P1 for Phases 8–10**

Only `expo.provider.js` has a timeout, written inline. Three more network
providers are about to be added. Without a shared wrapper, a hung gateway call
would hold a request open for Node's default socket timeout — and the payment
path is the one where that is most expensive.

### 5.5 Graceful shutdown — **already present**

`server.js` handles SIGTERM/SIGINT, closes the HTTP server, flushes telemetry
(Phase 7), disconnects the database, and force-exits after 10s.

**One real gap:** it does not drain in-flight requests before closing, and it
does not stop accepting new connections during the drain window. Minor.

### 5.6 Security scan

| Check | Result |
|---|---|
| Secrets in the repository | **Clean.** `.env` is ignored; `.env.example` is placeholders only; `557f285` ignores credential and signing files repository-wide |
| Secrets in logs | **Handled** by Phase 7 redaction, asserted by 31 specs |
| Stack traces to clients | **Correct.** `errorHandler` attaches `stack` only when `!isProduction`, and replaces non-operational messages with a generic string |
| API keys in responses | **None.** `/health/ready` reports states, never values — asserted |
| Tokens | Access token in memory only; refresh token in an httpOnly cookie; native clients get it in the body behind an explicit header |
| Webhook surface | Signature + constant-time compare + replay index + amount re-check + rate limit |

**Note:** the three new providers will each hold a live API key. That is the
main new secret-handling surface this work introduces, and it is why every one
of them gets a redaction test.

### 5.7 Dependency audit — **run**

| Package set | critical | high | moderate | low |
|---|---|---|---|---|
| `server` (production deps) | 0 | 0 | 0 | 0 |
| `server` (incl. dev) | 0 | 0 | 0 | 0 |
| `client` | 0 | 0 | 0 | 0 |
| `mobile` | 0 | 0 | **14** | 0 |

All 14 mobile findings are one root cause: `decode-uri-component <= 0.4.2`,
"denial of service via exponential decoding of malformed percent-encoded input",
reached through `@expo/cli` → `expo` / `expo-router`.

**Real production risk: none.** `@expo/cli` is the build toolchain, not shipped
in the app bundle, and the vulnerable parse path is not reachable from a user
input in this application. The advertised fix is `expo-router@5.1.11`, a
**major** version bump of the router the whole mobile app is built on — a
breaking change with real regression risk, traded against a DoS in a build tool.

**Recommendation: do not take the major bump.** Record it and revisit when
Expo's own SDK line carries the fix. Reported here rather than silently fixed or
silently ignored.

---

## 6. Phase 12 — E2E: what exists, what is honestly reachable

The browser suite from Phase 6 is 66 specs covering 42 gated routes as their
real owner, plus the checkout journey, mobile viewports and role boundaries.

The Phase 12 list asks for full journeys including `payment → webhook → refund`,
`settlement → payout`, and the B2B and ads lifecycles.

**Those are already proven — by the backend suite, against the database**, which
is the only place financial invariants *can* be proven. `docs/PAYMENTS.md`
lists them: concurrent verification commits stock once, a refund never exceeds
the amount paid, `onHand = available + reserved` after every commit.

Re-driving them through a browser would be slower, flakier, and would prove less.
So Phase 12 will:

- extend the **browser** suite where a browser sees something an API test cannot
- rely on the **backend** suite for financial invariants, and say so plainly
- run the mobile typecheck and report build status honestly

**`Android build` / `iOS build verification` cannot be completed here.** Both
require the EAS toolchain, a signing identity, and — for iOS — macOS. I will run
the typecheck and the test suite, and report the build as *not attempted*, with
what it needs.

---

## 7. Plan, in order

| # | Work | Risk |
|---|---|---|
| 1 | Shared HTTP wrapper: timeout, retry classification, redacted errors | low — new file |
| 2 | `safeStringify` on top of Phase 7 redaction; fix `auditLog.diff` | low |
| 3 | Server socket timeouts + shutdown drain | low |
| 4 | `razorpay.provider.js` + env + tests | medium |
| 5 | `resend.provider.js` + env + tests | medium |
| 6 | `razorpayx.provider.js` + env + tests | medium |
| 7 | `PROVIDER_SANDBOX_VERIFIED` boot gate + productionSafety rules | low |
| 8 | E2E extension, full verification, report | low |

Business logic — `payment.service.js`, `payout.service.js`,
`notificationDelivery.service.js`, the models, the lifecycles — is **not**
touched by any of it. Every one of these is a new file, an env variable, or a
call-site fix in a shared utility.

---

## 8. Expected verdict

**NOT READY**, and for exactly one reason: no provider adapter will have been
exercised against its vendor's sandbox.

Everything else on the release gate can be closed. The remaining step is
concrete, small, and belongs to whoever holds the credentials:

1. obtain sandbox keys for the three vendors
2. run each adapter against them
3. set `PROVIDER_SANDBOX_VERIFIED=payment,email,payout`
4. re-run the suite

Claiming READY without that step would be the precise failure this repository's
own documentation warns about.
