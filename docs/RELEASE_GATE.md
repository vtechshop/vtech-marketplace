# Release gate

Production hardening and provider adapters. Written after the work, against the
audit in `docs/PRODUCTION_GAP_AUDIT.md`.

---

## Verdict

# 🔴 NOT READY

**One blocker, and it is the one the brief named:** no provider adapter has been
run against its vendor's sandbox.

Everything else on the gate is closed. The remaining step is small, concrete,
and belongs to whoever holds the credentials — it is spelled out in §4.

The brief's own rule is *"do not claim READY if payment provider not real"*. An
adapter that has never exchanged a byte with Razorpay is not yet real, however
carefully it is written and however green its tests are. Saying otherwise would
be the precise failure this repository's own documentation has warned about
since Phase E.

---

## 1. Completed

### Phase 1 — hardening

| Fix | Where | Tests |
|---|---|---|
| Safe, deterministic, secret-free serialisation | `utils/safeStringify.js` | 39 |
| `auditLog.diff()` no longer throws on a cycle, no longer key-order sensitive | `services/auditLog.service.js` | (above) |
| Shared provider HTTP wrapper — timeout, classification, correlation | `services/providerHttp.js` | 34 |
| Request draining and shutdown refusal | `middleware/shutdown.js` | 12 |
| Server socket timeouts | `server.js` | — |

**The AuditLog bug was two bugs.** The known one: `JSON.stringify` throws on a
circular structure, the throw escapes `recordAudit`, and the audit entry is lost
— for exactly the rich objects most worth recording. The one found while fixing
it: `JSON.stringify` is **key-order sensitive**, and Mongoose does not guarantee
an order between a constructed document and a loaded one, so equal objects
compared as *changed* and wrote audit entries about changes that never happened.
A reviewer cannot tell those from real ones, which quietly devalues the whole
trail. Sorted keys fix it; `diff()` returning `null` for a reordered document is
asserted.

**The redaction list was consolidated, not duplicated.** `auditLog.service.js`
carried its own six-name, exact-match deny list — it caught `refreshToken` and
missed `refresh_token`, and named no signature, no API key and no bank field at
all. It now shares `isSecretKey` with the logger. Two lists drift, and the day
they drift is the day one is missing the field that leaks.

**What `safeStringify` deliberately does *not* share** with the logger is the
truncation bound. The logger caps strings at 2,000 characters so one line cannot
become a megabyte during an error burst. Sharing that here would make two
5,000-character descriptions differing at character 4,000 serialise identically,
and the audit trail would record "nothing changed" about a real edit. Sharing
the *policy* and not the *bounds* is the correct factoring.

**Socket timeouts** were absent entirely. Node's defaults are 300s per request —
a slow-loris with no attacker skill required — and 5s keep-alive, which is
*shorter* than Render's 60s proxy and produces sporadic unreproducible 502s.
Now 30s / 65s / 70s.

**Draining** closes a real gap: `server.close()` does not wait for in-flight
requests, so a deploy can kill a process mid-checkout. The customer then gets an
error page for a payment that succeeded, and often pays again. Now: SIGTERM →
readiness probe fails (load balancer stops routing) → in-flight requests finish
→ idle sockets closed → database and telemetry closed.

### Phase 2–4 — provider adapters

| Adapter | Contract | Tests |
|---|---|---|
| `payment/providers/razorpay.provider.js` | all 6 functions | 42 |
| `notification/providers/resend.provider.js` | `send` (no `verify` — see below) | 29 |
| `payout/providers/razorpayx.provider.js` | all 5 functions | 35 |

**No business logic changed.** Not one line of `payment.service.js`,
`payout.service.js`, `notificationDelivery.service.js`, or any model. The
adapters are new files plus three registry entries, which is what the provider
abstraction was built for.

Three decisions worth recording:

**A 5xx means different things on different rails.** The email adapter treats a
500 as TRANSIENT — the message was not queued, retry it. The payout adapter
treats the same code as **UNKNOWN**, because a 500 from a payment rail can
arrive after the instruction was accepted and before the response was written.
The cost of being wrong is an email nobody got versus a seller paid twice. The
two rails classify the same status differently and that is correct, not an
inconsistency.

**`resend.provider.js` declares no `verify()`.** The contract makes it optional.
Resend's retrieve endpoint needs the id that a timed-out request never returned,
so there is no honest way to answer "did the message I sent under this key
go?". An UNKNOWN delivery therefore waits for a human — which is the correct
outcome, rather than a guess dressed up as a check.

**Only the refund retries.** Every other provider call is a single attempt. A
refund is retried because Razorpay's idempotency key makes it safe and the test
asserts the *same* key goes with the retry. The payout transfer is **never**
retried even though it also carries a key: the HTTP layer cannot distinguish
"the rail refused" from "the rail accepted and the response was lost", and the
call that moves money is the wrong place to be clever. Recovery is `verify()`,
which asks the rail rather than guessing.

### The sandbox gate

`PROVIDER_SANDBOX_VERIFIED` — a comma-separated subset of `payment,email,payout`.

`config/productionSafety.js` **refuses to boot production** on any live
(non-mock) rail whose name is absent. This is the mechanism that turns "we never
tested it against the real thing" from a sentence in a document into something
the process enforces.

It is a **human attestation**. Nothing in the code can establish it, which is
exactly why it is a boot gate and not a test. An adapter can be written
correctly against a vendor's documentation, pass every test, and still be wrong
about a field name, a header case, or where an error nests — and a unit test
cannot find that, because it asserts the adapter against the same assumption the
adapter was built on.

---

## 2. Provider implementation status

| Rail | Adapter | Contract | Adapter logic tested | Sandbox verified | Production-usable |
|---|---|---|---|---|---|
| Payment | razorpay | ✅ | ✅ 42 specs | ❌ | ❌ blocked by gate |
| Email | resend | ✅ | ✅ 29 specs | ❌ | ❌ blocked by gate |
| Payout | razorpayx | ✅ | ✅ 35 specs | ❌ | ❌ blocked by gate |
| Push | expo | ✅ | ✅ | ✅ (pre-existing) | ✅ |
| Telemetry | console | ✅ | ✅ | n/a | ✅ |

---

## 3. Sandbox verification status

**None of the three.** No credentials, no network access to any vendor sandbox
in this environment.

What this means precisely — and the distinction matters:

| Proven | Not proven |
|---|---|
| the adapter computes the HMAC the documentation describes | that the vendor's sandbox sends the fields the adapter reads |
| the adapter refuses a forged signature, a wrong order, a stale amount | that the signature header arrives in the case the adapter expects |
| every HTTP outcome maps to the right contract vocabulary | that the vendor's error body nests where the adapter looks |
| the idempotency key is passed through and never regenerated | that the vendor honours it the way the documentation says |
| no credential reaches a log, an error, or a telemetry event | |

---

## 4. Remaining blockers

### P0 — sandbox verification (the only one)

1. Obtain sandbox credentials: Razorpay, Razorpay**X**, Resend.
2. Set `PAYMENT_KEY_ID` / `PAYMENT_KEY_SECRET` / `PAYMENT_WEBHOOK_SECRET`,
   `PAYOUT_KEY_ID` / `PAYOUT_KEY_SECRET` / `PAYOUT_ACCOUNT_NUMBER`,
   `EMAIL_API_KEY` / `EMAIL_FROM` in a **staging** environment.
3. Exercise, and watch what comes back:
   - a payment end to end, including a real webhook delivery
   - a deliberately forged webhook — it must be refused
   - a partial refund, then the *same* refund again — one refund must exist
   - one email, and one to an invalid address
   - one payout to a test beneficiary, and one `verify()` on it
4. Fix whatever the sandbox reveals. **Expect something.**
5. Set `PROVIDER_SANDBOX_VERIFIED=payment,email,payout`.
6. Re-run the suite.

Estimated: an afternoon, once credentials exist.

### Not blockers, recorded

| Item | Severity | Note |
|---|---|---|
| `expo-router` DoS advisory (14 moderate) | P3 | `decode-uri-component` via `@expo/cli`, a **build tool** not shipped in the bundle. npm's suggested fix is `expo-router@5.1.11` — a **downgrade** from the installed 57.0.18, so the advice is not applicable. Do not take it |
| 4 Expo packages one patch behind | P4 | `npx expo install --check` when convenient |
| Android / iOS builds not attempted | P2 for release | Needs EAS, a signing identity, and macOS for iOS. Typecheck and 58 unit tests pass |
| No tracing, no metrics | P3 | `docs/OBSERVABILITY.md` §11; the OTLP adapter is where tracing would go |
| Correlation does not cross into background work | P3 | Documented; `requestId` is optional everywhere it is read |

---

## 5. Production environment variables

### Required — the platform will not boot without these

```bash
NODE_ENV=production
MONGODB_URI=                       # managed cluster; a loopback URI is fatal
JWT_ACCESS_SECRET=                 # 32+ chars, DIFFERENT from the refresh secret
JWT_REFRESH_SECRET=                # 32+ chars
CORS_ORIGINS=https://…             # https only, no loopback
COOKIE_SECURE=true
COOKIE_SAME_SITE=none
LOG_LEVEL=info                     # `debug` is fatal in production
```

### Required for money to move

```bash
PAYMENT_PROVIDER=razorpay
PAYMENT_KEY_ID=
PAYMENT_KEY_SECRET=
PAYMENT_WEBHOOK_SECRET=            # 16+ chars; without it no callback is trusted

PAYOUT_PROVIDER=razorpayx
PAYOUT_KEY_ID=
PAYOUT_KEY_SECRET=
PAYOUT_ACCOUNT_NUMBER=             # ours — the account transfers are funded from
PAYOUT_FINGERPRINT_SECRET=         # openssl rand -hex 32

PROVIDER_SANDBOX_VERIFIED=payment,email,payout
```

### Required for anyone to be told anything

```bash
EMAIL_PROVIDER=resend
EMAIL_API_KEY=
EMAIL_FROM=no-reply@yourdomain

PUSH_PROVIDER=expo
PUSH_PROVIDER_SECRET=
```

### Strongly recommended

```bash
TELEMETRY_PROVIDER=console         # `noop` warns: nothing can page anyone
ADS_PLACEMENT_SECRET=              # openssl rand -hex 32
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
```

Every one of these is declared in `server/.env.example` with the reasoning
beside it. `config/env.js` is the only file in the codebase that reads
`process.env`.

---

## 6. Test numbers

_Filled after the final run — see §9._

---

## 7. Security status

| Check | Result |
|---|---|
| Secrets in the repository | **Clean.** No credential-shaped strings in tracked files; no `.env` tracked; the three new adapters contain only header names and vendor error codes |
| Secrets in logs | **Enforced structurally.** Every log line passes through key-based redaction; `providerHttp` never logs a request or response body at all |
| Secrets in telemetry | **Asserted per adapter** — each provider suite has a spec proving its key, its auth header, and (for payout) the account number cannot reach a captured event |
| Secrets in the audit trail | **Fixed this phase.** The old six-name exact-match list missed `refresh_token`, every signature and every bank field |
| Stack traces to clients | Only when `!isProduction`; non-operational messages replaced with a generic string |
| Bank account numbers | Never stored. `registerBeneficiary` is the only function that sees one; it returns a token, and the account number is asserted absent from logs even on the failure path |
| Webhook surface | Signature + constant-time compare + replay index + amount re-check + rate limit |
| Request size | 1MB JSON/urlencoded; uploads capped, 10 files |
| Slow-loris | Closed this phase — 30s request timeout |
| `npm audit` production deps | server 0, client 0, mobile 0 shipped (14 moderate in build tooling — see §4) |

---

## 8. Financial invariant status

Unchanged by this phase, and that is the point: no business logic was touched.
Proven by the backend suite against a real replica set, which is the only place
they can be proven.

| Invariant | Status |
|---|---|
| A browser can never make an order paid | ✅ no request schema can carry a status, amount or currency |
| Concurrent verification commits stock **once** | ✅ |
| A redelivered webhook commits stock **once** | ✅ unique `{provider, eventId}` insert before processing |
| A webhook racing a browser verification commits **once** | ✅ |
| A refund never exceeds the amount paid, including across partials | ✅ |
| The same refund key never pays twice, including concurrently | ✅ |
| `onHand = available + reserved` after every commit | ✅ |
| A payout is never sent twice | ✅ claim-before-call, immutable derived key |
| `UNKNOWN` never auto-retries and keeps its claim | ✅ and now asserted at the adapter layer too |
| Integer minor units end to end, no float arithmetic | ✅ the adapters pass amounts through unconverted |

---

## 9. Verification run

_Filled in below after the final run._
