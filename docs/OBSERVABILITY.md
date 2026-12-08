# Observability

How a production failure becomes something a human finds out about.

Phase 7. No business logic changed.

---

## 1. What was already here

Worth stating first, because most of the usual Phase-7 checklist was already
done and redoing it would have been the duplication this phase was told to
avoid.

| Item | State before Phase 7 |
|---|---|
| Structured logging | **Present.** `config/logger.js` — levelled, JSON-per-line in production, dependency-free |
| Request id middleware | **Present.** Assigned in `app.js` since Phase N9, echoed as `X-Request-Id`, validated against a strict pattern |
| Request id in error responses | **Present.** `errorHandler` puts it in the envelope |
| Request id in the audit trail | **Present.** `AuditLog.metadata.requestId` |
| `console.log` in application code | **None.** Two `console.error` calls in `config/env.js`, which run *before the logger can exist* — the logger imports `env`. They stay |
| Failure sites logged | **Present**, and carefully: `payout.service.js` already carried "never the payload — it carries a beneficiary token" |
| Health endpoint | **Present**, liveness only |

So the checklist item "replace important console logs" had nothing to replace.
That is reported rather than invented work.

### What was actually missing

1. **Correlation stopped at the edge.** `req.id` reached everything holding a
   `req` — which excluded every service. The four log lines that matter most
   during an incident all live in services.
2. **Nothing forwarded anywhere.** No error tracker, no port for one.
3. **No taxonomy.** Failures were prose. An alert cannot match prose.
4. **Redaction was a comment.** Correct, and unenforceable.
5. **Readiness was unanswerable.** No way to ask whether the deployment could
   do its job — only whether the process was alive.
6. **`LOG_LEVEL=debug` was permitted in production.**

---

## 2. The shape

```
                    ┌──────────────────────────────────────────┐
  HTTP request ───► │ middleware/requestContext.js             │
                    │   assigns req.id, echoes X-Request-Id,   │
                    │   opens the AsyncLocalStorage store      │
                    └───────────────┬──────────────────────────┘
                                    │ every await below runs inside it
                    ┌───────────────▼──────────────────────────┐
   any service ───► │ config/logger.js                         │
   any middleware   │   + correlation id   (context.js)        │
                    │   + redaction        (redact.js)         │
                    │   + telemetry        (observability/)    │
                    └───────┬──────────────────────┬───────────┘
                            │                      │
                   stdout / stderr        telemetry provider
                   (one JSON per line)     noop | console | memory
                                                  │
                                          Sentry / OTLP adapter
                                          (§6 — twenty lines)
```

Everything hangs off `logger`. That is the design decision the whole phase
rests on: the ~40 existing `logger.*` call sites gained correlation, redaction
and error tracking **without being edited**.

---

## 3. Correlation

### The problem, concretely

A customer's checkout fails. They quote the request id from the error page.
You grep the logs and find the 500 — and *not* these:

```
payment.service.js:289   Payment provider failed to open an attempt
payout.service.js:525    Payout provider threw
notificationDelivery.js  Email provider threw
settlement.service.js    Settlement release failed
```

A service does not receive the request that caused it. Before Phase 7 those
lines had no id, and joining them meant matching timestamps by eye.

### The alternative that was rejected

Thread `req` through every service signature. It works, and it means editing
`order.service`, `payment.service`, `inventory.service`, `settlement.service`
and every subscriber to carry a value none of them use — a large diff through
business logic, to add monitoring. Phase 7's first rule forbids exactly that.

### What was done

`AsyncLocalStorage`, opened by `requestContext` and read by `logger`. Node
built-in, stable since 16, this project requires 20+.

```js
// middleware/requestContext.js — next() is called INSIDE the store
return runWithContext({ requestId: req.id, method: req.method, path: req.originalUrl }, next);
```

```js
// config/logger.js — every line, without its author doing anything
const ambient = getContext();
const merged = { requestId: ambient.requestId, ...context };
```

`authenticate()` adds `userId` once identity is known, because the context is
opened before authentication runs. **The id only** — a log drain is widely read,
and an email address in every line is a privacy problem that arrives quietly.

### The sharp edge, stated

Work that **outlives the request** — a promise nobody awaited, an event
subscriber — may run inside or outside the store depending on where it was
scheduled. This is not a bug to fix; it is why `requestId` is optional
everywhere it is consumed. **A log line with no correlation id is normal for
background work and must never be treated as an error.**

`observability/context.js` exports the raw `AsyncLocalStorage` so a future
queue worker can re-bind an id carried on a job row, rather than inventing a
second correlation mechanism.

---

## 4. The failure taxonomy

`src/constants/observability.js`. Six values, treated as **append-only**: they
are the operational contract the way `ERROR_CODES` is the API contract, and
rewording one breaks an alert somewhere.

| Value | Raised where | Level |
|---|---|---|
| `PAYMENT_FAILURE` | provider threw opening an attempt; provider reported a different amount | error |
| `WEBHOOK_FAILURE` | signature verification failed; callback for an unknown payment; callback with a mismatched amount | warn / error |
| `PAYOUT_FAILURE` | payout provider threw, or its outcome is `UNKNOWN` | error |
| `NOTIFICATION_FAILURE` | notification not created, not queued, or delivery threw | error |
| `INVENTORY_RESERVATION_FAILURE` | stock could not be held for an order | warn |
| `UNEXPECTED_ERROR` | any 5xx that was not an `ApiError` we raised (`isOperational: false`) | error |

### Why these levels

**`INVENTORY_RESERVATION_FAILURE` is a warning** because it is usually *not a
bug*: the last unit sold while the customer was on the checkout page, and
refusing is the system working. It is named anyway, because **the rate is the
signal**. A steady trickle is a marketplace. A spike is either a stock feed that
stopped updating or counters that have drifted — and from inside one request
those look identical. They separate on a graph, and only if the points are on
it.

**`WEBHOOK_FAILURE` on a bad signature is a warning** for the same reason it
returns 401 rather than 500: it is an authentication failure, not a crash. But
it is either the gateway's signing configuration having drifted — in which case
real payments are silently not being confirmed — or somebody forging payment
confirmations. Both need to be seen quickly, and neither is visible as one 401
among all the other 401s.

**A 5xx that *is* operational is still captured.** `ApiError.serviceUnavailable('Database is unavailable')`
was raised on purpose, but the condition behind it is an outage.

### Capture happens *before* the log-level check

Deliberate, and load-bearing. `LOG_LEVEL=error` is a reasonable production
setting, and it would otherwise silence every warn-level capture — including
`WEBHOOK_FAILURE`. **Turning the log volume down must not turn the pager off.**

### What was added at the call sites

One field. For example:

```js
 logger.error('Payout provider threw', {
+  failure: FAILURE.PAYOUT,
   payoutId: String(payout._id),
   // The message only. Never the payload — it carries a beneficiary token.
   message: error.message,
 });
```

Two sites had no log line at all and gained one immediately *before* an
unchanged `throw`: `inventory.service.js` (reservation refused) and
`payment.service.js` (webhook signature verification failed).

---

## 5. Redaction

`src/observability/redact.js`. Everything reaching a log drain or a tracker
passes through it.

**Key-based, never value-based.** Value-sniffing ("does this look like a JWT?")
fails in both directions: it misses an opaque gateway token that looks like an
order id, and it mangles a product description containing a long word. A key
called `token` is a token regardless of its contents, and that judgement does
not depend on a pattern staying accurate.

**Substring match, case- and separator-insensitive.** `token` catches
`refreshToken`, `token_hash`, `X-Refresh-Token` and `beneficiaryToken` without
any being listed. Over-matching is the intended failure direction and is
asserted, so nobody "fixes" it later: a redacted field that did not need it
costs a debugging session; a leaked one costs a credential rotation.

Covered: credentials and session material, signatures and digests, one-time
codes, and payment/payout instruments — `accountNumber`, `ifsc`, `upi`,
`beneficiary`, `cardNumber`, `cvv`, `pan`, `aadhaar`.

> This platform deliberately stores no bank details. It does not need to: a
> **provider response echoes back the request it was sent**, and that response
> is exactly what gets logged when something goes wrong. That is the realistic
> leak, and it is the one asserted in `tests/unit/redaction.test.js`.

**Free text is scrubbed by value too (Security Fix 5).** Keys cannot reach the
inside of a string: a duplicate-key error reads `dup key: { email: "…" }`, a
failed fetch names its URL with the query attached. So every string in a log
context, every log message and every telemetry message passes through
`scrubText`, which blanks a narrow set of reliable shapes: email addresses,
Indian mobile numbers (`utils/contactDetails.js`), JWTs, the credential after
`Bearer`/`Basic`, the value of any URL query parameter whose *name* is secret
or personal (`?token=`, `&signature=`, `&email=`), and Cloudinary signed-path
segments. Personal *keys* (`email`, `phone`, `mobile`) are blanked in logs and
telemetry, but not in the audit trail, which must still show an email change.

**No adapter receives a raw Error.** `capture()` hands every provider
`sanitiseError(error)`: a new `Error` with the same `name` and stack frames, but
with the message, the stack text, the `cause` chain and `AggregateError.errors`
scrubbed, and any other own fields (`keyValue`, `config`, `statusCode`) passed
through `redact` into `details`. The adapter sketches below therefore send only
scrubbed data. What is still not caught: a secret stored under an innocuous key
*and* shaped like none of the patterns above, for example an opaque token under
`ref`.

**Also a survivability guard.** Cycles become `[circular]` rather than throwing —
`auditLog.service.js` has already lost entries to `JSON.stringify` on a
circular structure, and a throw *inside a logger on the error path* turns a
handled failure into an unhandled one. Depth, array length, key count and string
length are all bounded, so one `logger.error` holding a populated Mongoose
document cannot write a megabyte per occurrence during a burst.

**The limit, stated honestly:** a secret stored under an innocuous key still
escapes. This is a floor, not a guarantee — and a far higher floor than a
comment.

---

## 6. The telemetry port

`src/observability/telemetry.contract.js` — the same shape as the payment,
payout, email and push rails: a contract file, a `providers/` directory, a
registry resolving from the environment. A fifth rail written a fifth way would
be the duplication this phase forbids.

```js
{ name: string, capture(event): void, flush?(): Promise<void> }
```

### The event, and why it looks like this

The fields are the **intersection** of Sentry's event and OpenTelemetry's log
record, so an adapter for either is a field rename:

| ours | Sentry | OpenTelemetry |
|---|---|---|
| `severity` | `level` | `severityText` |
| `message` | `message` | `body` |
| `error` | `captureException` | `recordException()` |
| `failure` | `tags.failure` | `attributes['failure.kind']` |
| `requestId` | `tags.request_id` | `attributes['request.id']` |
| `context` | `extra` | `attributes` |
| `timestamp` | `timestamp` | `observedTimeUnixNano` |

### Shipped providers

| Name | Use |
|---|---|
| `noop` | **Default.** Forwards nowhere. Logging is unaffected — nothing is lost, it simply cannot page anyone |
| `console` | One JSON line to stderr, marked `telemetry: true`. A **real production choice** anywhere stderr is already collected — Render, Fly, Cloud Run, a k8s cluster with Fluent Bit — where the shortest path to alerting is a saved search, not a vendor SDK |
| `memory` | Bounded in-process buffer, for tests. **Fatal in production** |

`noop` is the default rather than `console` because defaulting to `console`
would double every error line in every deployment that has not thought about
telemetry yet, and "the logs are twice as long" is how people learn to ignore
them.

### Why there is no Sentry module in `providers/`

The same reason `payment/providers/` contains no half-written Razorpay: **an
unfinished integration that looks finished is worse than an absent one.** A
telemetry adapter that silently drops events is indistinguishable from a healthy
platform — you find out during the incident it was bought for.

Nobody here has run one against a real DSN or a real collector. Both adapters
are below, complete, and they are short on purpose: that shortness *is* the
proof the port has no vendor lock in it.

#### Sentry

```bash
npm install @sentry/node
```

```js
// src/observability/providers/sentry.provider.js
import * as Sentry from '@sentry/node';
import env from '../../config/env.js';

Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV, tracesSampleRate: 0 });

export default {
  name: 'sentry',

  capture(event) {
    const scope = {
      level: event.severity === 'warn' ? 'warning' : event.severity,
      tags: { failure: event.failure ?? 'untagged', request_id: event.requestId ?? 'none' },
      extra: event.context,
    };

    // event.error is already a sanitised copy (redact.js `sanitiseError`), never the thrown object.
    if (event.error) Sentry.captureException(event.error, scope);
    else Sentry.captureMessage(event.message, scope);
  },

  flush: () => Sentry.flush(2000),
};
```

#### OpenTelemetry

```bash
npm install @opentelemetry/api-logs @opentelemetry/sdk-logs @opentelemetry/exporter-logs-otlp-http
```

```js
// src/observability/providers/otlp.provider.js
import { LoggerProvider, BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { SeverityNumber } from '@opentelemetry/api-logs';

const provider = new LoggerProvider();
provider.addLogRecordProcessor(new BatchLogRecordProcessor(new OTLPLogExporter()));
const otelLogger = provider.getLogger('marketplace-api');

const SEVERITY_NUMBER = { error: SeverityNumber.ERROR, warn: SeverityNumber.WARN };

export default {
  name: 'otlp',

  capture(event) {
    otelLogger.emit({
      severityText: event.severity,
      severityNumber: SEVERITY_NUMBER[event.severity],
      body: event.message,
      attributes: {
        'failure.kind': event.failure,
        'request.id': event.requestId,
        'exception.type': event.error?.name,
        'exception.stacktrace': event.error?.stack,
        ...event.context,
      },
    });
  },

  flush: () => provider.forceFlush(),
};
```

Then, in both cases:

1. add the module to the map in `observability/providers/index.js`
2. add the name to the `TELEMETRY_PROVIDER` enum in `config/env.js`
3. add its credential to `config/env.js` and to the deployment

No business logic moves. That is the point of the abstraction.

### Why this resolver does not throw, when the payment one does

`payment/providers/index.js` throws on a missing or mock-in-production
provider. Right: it runs when money would move, and refusing is safer than
proceeding.

This resolver runs from **inside `logger.error()`, on the error path, while
something has already gone wrong.** A throw there converts a handled failure
into an unhandled one and can take down the process that was trying to report
it — the monitoring equivalent of a smoke alarm that starts fires.

So misconfiguration degrades to `noop` and is reported through two channels that
are safe to fail into: `productionSafety.js` refuses to boot on `memory`, and
`/health/ready` reports what actually resolved.

`capture()` itself never throws either. Its last resort is a raw
`process.stderr.write` — never `logger`, which would recurse into itself.

---

## 7. Health endpoints

Three, answering different questions for different readers.

| Endpoint | Question | Cost | Reader |
|---|---|---|---|
| `GET /health` | is this process alive | free | Render, every few seconds |
| `GET /api/v1/health` | is the API layer up | free | clients |
| `GET /health/ready` | **can this deployment do its job** | one `ping` + one aggregation | a monitor, and a human during an incident |

`/health` and `/api/v1/health` are **unchanged** by this phase. Render polls the
first to decide whether to keep the instance in rotation, and the E2E stack
asserts its shape; a health check that runs a database aggregation is one that
fails under the load it exists to detect.

### `/health/ready`

```jsonc
{
  "ready": true,
  "components": {
    "database": { "state": "ok", "status": "connected", "latencyMs": 2 },
    "queue":    { "state": "ok", "waiting": 0, "failed": 0, "processing": 0,
                  "oldestWaitingMinutes": 0, "stallThresholdMinutes": 10 },
    "providers": {
      "payment":   { "state": "degraded", "configured": "mock", "webhookSecret": "missing" },
      "payout":    { "state": "degraded", "configured": "mock" },
      "email":     { "state": "degraded", "configured": "mock", "sender": "configured" },
      "push":      { "state": "degraded", "configured": "mock" },
      "media":     { "state": "degraded", "configured": "none" },
      "telemetry": { "state": "ok", "configured": "console", "active": "console" }
    }
  },
  "degraded": ["payment", "payout", "email", "push", "media"]
}
```

**Only the database decides `ready`.** A readiness probe returning 503 because
email is on the mock provider would take a working storefront out of rotation
over a rail nobody is using this second — the outage-for-a-monitoring-gap trade
`productionSafety.js` already rejects in the same words. Degraded components are
*reported*, at length, for a human to read.

**A `ping`, not `readyState`.** `readyState === 1` means the driver *believes* it
has a connection; it can hold that belief through a network partition until a
socket timeout fires, which is exactly the window a readiness probe exists to
catch.

**The queue** is `NotificationDelivery` — the platform's only queue, and where a
silent failure hides best: nothing 500s when deliveries stop being drained, the
API is perfectly healthy, and the first symptom is a customer saying the email
never arrived. A backlog is not a fault; a backlog whose *oldest member keeps
getting older* is a worker that is not running. Only the age distinguishes them,
which is why `oldestWaitingMinutes` is reported and not just a count.

**Telemetry reports the resolution, not the configuration** — "you asked for X,
you are running Y, because Z". A health check echoing the environment variable
would say everything was fine while events went nowhere.

### It reports states, never values

The endpoint is unauthenticated, because a probe cannot hold a token. So: no
keys, no URIs, no DSNs, no hostnames. Provider *names* are reported — `mock`
versus a gateway name is the entire question an operator is asking, and it tells
an attacker which public gateway a shop uses, which is visible from the checkout
page anyway. The precedent is `/api/v1/health`, which already reports
`cloudinary: 'configured' | 'not_configured'`.

Asserted: `tests/integration/observability.api.test.js` fails if the Mongo URI
or either JWT secret appears in the response.

---

## 8. Production-safe log levels

Two new boot rules in `config/productionSafety.js`.

**`LOG_LEVEL=debug` in production is FATAL.** Not a privacy failure — redaction
applies at every level — but a volume failure with a signal cost: debug lines
bury the error lines they sit among, they are billed by every log drain that
charges by ingest, and the usual reason the setting is there is that somebody
turned it up during an incident and never turned it back down. Fatal *because it
is silent*: nothing downstream behaves differently, so the only way it is ever
noticed is a bill.

**`TELEMETRY_PROVIDER=memory` in production is FATAL.** The same class as
`RATE_LIMIT_MAX=100000`: a test value that has reached a deployment. The
registry degrades it to `noop` rather than throwing, so boot is genuinely the
last chance to notice.

**`TELEMETRY_PROVIDER=noop` in production is a WARNING.** Degraded, not unsafe.

---

## 9. Operating it

### Finding one request

Every line carries `requestId`. The customer's error page shows it, the response
header `X-Request-Id` carries it, and the client may supply its own to join a
browser trace to a server one.

```bash
grep '"requestId":"<id>"' app.log        # the whole request, services included
```

### Alerting

On the `console` provider, every event is one stderr line with `telemetry: true`.
Suggested rules:

| Condition | Meaning |
|---|---|
| any `UNEXPECTED_ERROR` | a 5xx nobody predicted — always worth a look |
| any `PAYOUT_FAILURE` | money did not leave, or its outcome is unknown |
| `WEBHOOK_FAILURE` rate > 0 sustained | gateway signing config drifted, **or** somebody is forging confirmations |
| `PAYMENT_FAILURE` rate above baseline | the gateway is having a bad day |
| `INVENTORY_RESERVATION_FAILURE` **spike** | stock feed stopped, or counters have drifted — a trickle is normal |
| `NOTIFICATION_FAILURE` sustained | the provider is rejecting, or the sender identity is wrong |
| `/health/ready` → 503 | the database cannot be queried |
| `queue.oldestWaitingMinutes` ≥ 10 | the delivery worker is not running |

### Turning telemetry on

```bash
TELEMETRY_PROVIDER=console   # anywhere stderr is collected
LOG_LEVEL=info               # error or warn also fine; debug is refused
```

---

## 10. Tests

| File | Covers |
|---|---|
| `tests/unit/redaction.test.js` | 31 specs — every secret key class, nesting through objects and arrays, the provider-response-echoing-its-request case, cycles, all four structural bounds, non-mutation |
| `tests/integration/observability.api.test.js` | 35 specs — correlation, capture, leakage, health |
| `tests/unit/productionSafety.test.js` | the two new boot rules, plus a fully-configured production deployment that now declares both |

Three choices in the test design are worth recording.

**`TELEMETRY_PROVIDER=memory` is selected through the real registry**, not by
stubbing `capture`. A test that stubs the provider proves the stub was
reachable; selecting the provider drives the contract assertion, the logger
wiring, the redaction and the severity filter — so "payment failures are
captured" is a claim about *the path*.

**The header-injection specs drive the middleware directly, not over HTTP.**
`supertest` cannot send `abc\r\nX-Evil: 1` — superagent throws
`Invalid character in header content` before a byte leaves the process. That is
a guard in the *test client*, and a suite leaning on it would assert nothing
about the server while appearing to pass. A hostile caller uses a socket.

**Correlation is asserted through the logger, not by reading the store.** The
store being populated is not the claim. The claim is that a line written by code
which was never handed the request comes out carrying its id.

---

## 11. What this does not do

- **No tracing.** No spans, no distributed context propagation. Correlation is
  an id on a log line, which is the right size for a single-service deployment
  and is where the OTLP adapter would be extended first.
- **No metrics.** No counters, no histograms, no `/metrics`. The rates in §9 are
  derived by counting log events, which is adequate at this scale and is the
  second thing to outgrow.
- **No log shipping.** The platform's stdout/stderr collection is assumed.
- **No sampling.** Every error and warning is forwarded. At current volume that
  is correct; a vendor adapter is where a sample rate would go.
- **Correlation does not cross into background work** that was not scheduled
  inside the request. See §3.
- **Redaction is key-based**, so a secret under an innocuous key still escapes.
  See §5.

None of these are blocking. All of them are cheaper to add on top of the port
than they would have been to retrofit.
