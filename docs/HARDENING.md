# Production hardening

What Phase N changed, what it found, and what an operator still has to do.

This document is the reference for anyone deploying, operating or reviewing the
platform. It is deliberately about *why*, not just *what* — a rule whose reason
is not written down gets removed by the next person who finds it inconvenient.

---

## 1. Configuration is fail-closed in production

`src/config/env.js` proves every variable is **present and well-typed**. It
cannot prove a value is **appropriate for the environment it landed in**, and
that gap is where production incidents come from. All of these are individually
valid, all of them are the default or a developer's existing `.env`:

```
CORS_ORIGINS=http://localhost:5173     valid URL list
COOKIE_SECURE=false                    valid boolean
RATE_LIMIT_MAX=100000                  valid positive integer
JWT_ACCESS_SECRET=<same as refresh>    valid 32+ character string
```

`src/config/productionSafety.js` runs at boot and classifies problems into two
buckets.

### Fatal — the process refuses to start

Reserved for misconfigurations that are **silently insecure**: nothing
downstream will ever notice, so boot is the last chance to.

| Rule | Why |
|---|---|
| `CORS_ORIGINS` must be set, HTTPS, and non-loopback | The default is `http://localhost:5173`. With `credentials: true`, anything on that origin can drive the API as the signed-in user. |
| `COOKIE_SECURE` must be `true` | The refresh token is a 30-day credential. Without `Secure` it travels over any plain-HTTP request to the domain. |
| `COOKIE_SAME_SITE=none` requires `COOKIE_SECURE` (**all environments**) | Browsers discard the cookie otherwise. Presents as "logged out on every reload". |
| `JWT_ACCESS_SECRET` ≠ `JWT_REFRESH_SECRET` | The split exists so a leaked access secret cannot mint refresh tokens. Share them and tokens still sign and verify perfectly — the only observable difference is the one that matters during an incident. |
| `MONGODB_URI` must not be loopback | Either talking to nothing, or to a throwaway container that loses orders on the next deploy. |
| `PAYMENT_WEBHOOK_SECRET` required with a live gateway | Without it, gateway callbacks cannot be authenticated and **any caller could mark an order paid**. |
| `RATE_LIMIT_MAX` ≤ 5,000 · `AUTH_RATE_LIMIT_MAX` ≤ 200 · `SEARCH_RATE_LIMIT_MAX` ≤ 5,000 | `tests/setup.js` sets `100000`. That value copied into a production dashboard switches rate limiting off with no log line. The ceilings are far above any operating value and far below the test one. |

### Warning — degraded, but already fail-closed at the point of use

A mock payout provider refuses at the moment money would move; a missing
`ADS_PLACEMENT_SECRET` throws when a placement is signed. Making those fatal
would take **the entire platform** offline — browsing, vendor console, admin —
because one peripheral rail is unconfigured. A storefront that cannot pay
affiliates is degraded; one that will not boot is an outage.

Warned: mock payment provider, mock payout provider, missing
`PAYOUT_FINGERPRINT_SECRET`, missing `ADS_PLACEMENT_SECRET`, unconfigured email.

### No message ever echoes a value

Every message names the **variable** and states the **rule**. A boot log reaches
Render's dashboard, a log drain, and pasted support tickets; a "helpfully"
verbose validator that prints the URI it did not like has published the
credential to all three.

---

## 2. Bounded reads

Every list endpoint already capped `limit`. Almost none capped `page`, and the
`page` cap is the one that matters.

A capped `limit` bounds the **response**. It does not bound the **work**. Offset
pagination is `$skip`, and MongoDB skips by walking and discarding, so
`?page=5000000&limit=100` asks the server to step over five hundred million
index entries and return an empty array. It is a better denial-of-service
primitive than a large `limit`: cheap to send, empty in the access log, and the
cost lands on the collection's own index rather than on anything the response
reveals.

`src/modules/shared/pagination.validation.js` caps `page` at **10,000** across
all 21 paged endpoints. At the largest `limit` the API offers that reaches the
millionth record. It **rejects with 422 rather than clamping** — clamping would
answer `?page=999999` with page 10,000's contents, which the client cannot
detect.

Cursor pagination was considered and rejected: an admin table needs "page 7 of
412", a total, and the ability to jump, none of which a cursor provides without
keeping the offset query anyway.

---

## 3. Query plans

**The systematic finding of this phase.** Almost every list surface had an index
shaped `{ owner, status, createdAt }`. It serves the *filtered* view perfectly
and the *unfiltered* view not at all — with `status` absent, `createdAt` is no
longer a continuation of the key pattern, so MongoDB reads the owner's entire
history and sorts it in memory.

**The unfiltered view is the one that opens by default.** So the fast path was
the one nobody takes.

This is a correctness problem, not a speed one. MongoDB refuses any in-memory
sort over 32MB and returns an **error**. These endpoints work in development,
work in staging, and then one seller's order list stops loading entirely at a
size nobody was watching for.

Migration `017-hot-path-indexes` adds 21 indexes, each measured with
`explain('queryPlanner')` against the live cluster for the filter and sort the
service actually issues. Sixteen blocking sorts and six collection scans became
zero. See the migration header for the full before/after table.

Two candidates were **rejected** by measurement:

- Rewriting the queries instead of indexing. MongoDB can sometimes avoid a
  blocking sort by turning a skipped equality key into a bounded `$in` (the
  "explode for sort" plan). Tried on both `Order` and `Product`; it does not
  work, because `Order.sellers` and `Product.channels` are **arrays**, and a
  multikey key cannot provide an ordering for a field that follows it.
- `{ order, createdAt }` on `Payment`. It does blocking-sort — over the two or
  three attempts one order ever has.

`tests/integration/hardening.api.test.js` asserts the **plan** for fourteen hot
queries, so a future schema edit that drops an index fails a test rather than
degrading silently.

---

## 4. Rate limiting

Four layers, each measuring something different:

| Limiter | Window | Guards |
|---|---|---|
| `globalLimiter` | 15 min | Total volume from one address. |
| `authLimiter` | 15 min | Credential endpoints. Keyed by IP + email, skips successful requests. |
| `searchLimiter` **(new)** | 1 min | Burst on the aggregation-backed public reads. |
| `webhookLimiter` / `adEventLimiter` | 1 min | Gateway callbacks; ad event reports. |

`searchLimiter` exists because the global limiter bounds *how much* one address
asks for but not *what each request costs*. Three hundred product pages in
fifteen minutes is a shopping session; three hundred searches is a scrape.

Applied to the six aggregation-backed public reads: `/catalog/search`,
`/catalog/search/facets`, `/catalog/products`, `/catalog/facets`,
`/catalog/discover` and `/ads/sponsored`. **Not** applied to `/categories`,
`/categories/tree`, `/home` or a single product read — those are cheap, and a
limiter on the pages a shopper lands on first throttles the storefront rather
than an attacker.

Sized **against the global limiter**, not in isolation: 300 requests per fifteen
minutes averages 20/minute, and a storefront page view costs about three of
these requests, so 60/minute sits comfortably above the sustained rate already
permitted. That is the correct relationship — this bounds the *shape* of a
burst, the global limiter bounds the *volume*.

**`GET /r/:code` (referral capture) deliberately has no dedicated limiter.** It
records an anonymous click and redirects, and clicks pay nothing — commission
requires an attributed order, which requires a signed-in account. The global
limiter already caps it at 300 per fifteen minutes per address, and a tighter
one would only make a vanity counter marginally harder to inflate.

---

## 5. Uploads are verified by content

`file.mimetype` is not detected — multer reads it from the `Content-Type` header
of the multipart part, which the client writes. It is a claim, and it was the
only check. An SVG sent with `Content-Type: image/png` and a `.png` filename
passed every layer.

`verifyImageContent` checks the magic bytes against the declared type and
refuses a mismatch. It runs **after** multer, not in `fileFilter`, because the
filter is called when the part's headers arrive — before a single byte of
content has been buffered.

Path traversal is not on the list of defences here, deliberately:
`file.originalname` is never used to build a filename, folder or public id.
Storage is memory-only and the destination folder is chosen by the server from a
fixed table in `config/storage.js`.

---

## 6. User-supplied URLs

`z.string().url()` does not mean "a web address". It means "something `new URL()`
can parse", and that includes `javascript:`, `data:` and `vbscript:` — measured,
not assumed.

Two fields took a URL from one user and rendered it as an `href` to another:
`Shipment.trackingUrl` (seller → buyer) and `AffiliateProfile.website`
(affiliate → admin). A seller setting `trackingUrl` to a `javascript:` payload
got it rendered into the buyer's order page, with the platform inviting the
buyer to click it. **`rel="noopener noreferrer"` is not a defence** — those
attributes govern a navigation, and a `javascript:` href is not a navigation, it
is script execution in the current document.

Fixed in two layers: `httpUrl()` allowlists http/https at the boundary, and
`safeExternalUrl()` re-checks at the render. The second layer is not decoration
— rows written before the validator existed are only ever seen at the sink.

---

## 7. Cache correctness

The platform caches exactly two things, both deliberately:

| Cache | TTL | Invalidated by |
|---|---|---|
| Platform settings / maintenance flag | in-process | `platformSettings.invalidate()` on every write |
| Non-sellable seller ids | 15 s | Every `SellerProfile.status` write |

**Nothing else is cached**, and that is a decision rather than an omission.
Inventory availability, payment state, seller balance, payout state and order
state are all read live, every time. A stale answer to any of them is an
oversell, a double refund or a payment shown as complete that is not.

### Failure direction is a per-check decision

"Fail open" and "fail closed" are not a house style. The right answer depends on
what a *wrong* answer produces, and the two halves of the seller-visibility
service now differ deliberately:

| Function | Guards | On a read failure |
|---|---|---|
| `hiddenSellerIds()` | a **browse listing** | fails open to the last known-good cache — blanking the storefront on a database blip is worse than seconds of staleness |
| `isSellerSellable()` | the page somebody **orders from** | fails **closed** |

The second used to `return true` "consistently with the set above". It is not
the same decision. It is called from `getForBuyer` *after* the product has
loaded, so the failure branch fires precisely when the product read succeeded
and the seller read did not — and returning `true` there asserts the very thing
the failed read was supposed to establish: that this seller has not been
suspended for fraud. Refusing costs a transient 404 on a page that would have
404'd anyway had the other read been the one to fail.

**The rule: where a wrong answer produces an order, refuse. Where it produces a
slightly stale list, serve the list.**

### Invalidation

Phase N found the seller-visibility cache invalidated on **one of three** status
transitions. `setSuspension` did; `reviewVerification` and
`submitForVerification` did not — so a seller REJECTED at review kept selling for
up to fifteen seconds. Fifteen seconds is a much smaller window than the "for
ever" Phase M closed, but it is the same bug through a door nobody checked.

No Redis. Both caches are in-process and derived, so a second instance simply
recomputes; introducing a shared cache would add an availability dependency and
a coherence problem to solve a problem neither of these has.

---

## 8. Observability

- **Correlation id** on every request (`X-Request-Id`), in every log line and in
  every error envelope. A client-supplied id is honoured only when it already
  looks like an id (`[A-Za-z0-9_.:-]{1,64}`) and replaced otherwise — the value
  is reflected into a response header, the logs and the error body, and an
  unbounded or CR/LF-bearing string in any of those is a separate problem.
- **Errors**: `isOperational` is the privacy boundary. Errors raised on purpose
  show their message; anything else is `Something went wrong` in production
  while the real detail and stack go to the log with the request id. In
  development and test the message and stack ARE returned — deliberately, so a
  failing spec is debuggable.
- **Audit**: `recordAudit` now guards its *whole* body, not just the insert. The
  diff, scrub and normalise steps used to run outside the try, so a failure
  there produced a rejected promise that the caller's `.catch(() => {})`
  discarded in silence. An audit trail with silent holes is more dangerous than
  no audit trail, because it is trusted.

Never logged: passwords, JWTs, cookies, API keys, webhook secrets, bank account
numbers, private documents, chat attachments, full payment payloads.

---

## 9. What an operator must configure

Everything else has a working default. These do not:

| Variable | Consequence if unset |
|---|---|
| `MONGODB_URI` | Will not boot. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Will not boot. Must differ. |
| `CORS_ORIGINS` | **Will not boot in production** — the default is a localhost origin. |
| `COOKIE_SECURE=true` (+ `COOKIE_SAME_SITE=none` for a cross-site frontend) | **Will not boot in production.** |
| `PAYMENT_PROVIDER` + `PAYMENT_WEBHOOK_SECRET` | Payments refused. A live gateway without the secret will not boot. |
| `PAYOUT_PROVIDER` + `PAYOUT_FINGERPRINT_SECRET` | Payouts refused; destinations cannot be registered. |
| `EMAIL_PROVIDER` + `EMAIL_FROM` + `EMAIL_API_KEY` | Email deliveries recorded as SKIPPED. In-app notifications still work. |
| `ADS_PLACEMENT_SECRET` | Sponsored placements fail to sign. |
| `CLOUDINARY_*` | Uploads disabled. |

Run `npm run migrate` against the target cluster before or after the deploy —
either order is safe, and no backfill is required.

---

## 10. Known limitations

- **Rate limiting is per-instance and in-memory.** Two Render instances mean
  two independent buckets, so the effective ceiling is the configured value
  times the instance count. A shared store (Redis) is the fix and is a
  deliberate non-goal here: it trades a hard availability dependency for a
  factor-of-N precision gain on a control that is already an approximation.
- **Offset pagination past 10,000 pages is refused**, not served by another
  mechanism. No endpoint has a demonstrated need for it.
- **Search is MongoDB regex**, not a search engine. Deliberate; the reasoning
  is in the header of `server/src/services/search.service.js` and in migration
  `016-search-indexes`.
- **Index removal is deferred.** `inbox_recent` supersedes
  `participants.user_1_lastMessageAt_-1`, and `Product` carries four redundant
  single-field indexes from earlier phases. Dropping an index is one-way on a
  live collection and should be one decision made once against production
  index-usage statistics, not a side effect of a migration whose purpose is to
  add.
- **The production error branch is exercised by one spec** that replaces the
  frozen `env` module. Everything else in the suite necessarily observes the
  test branch.
