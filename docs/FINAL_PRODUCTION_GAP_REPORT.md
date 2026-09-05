# Final production gap report

The distance between the current release candidate and a marketplace that can
take a real payment from a real customer.

Written from source, routes, models, tests and runtime — not from phase claims.
Baseline commit `557f285`.

---

## 1. Where this actually is

| Area | Complete | What the number means |
|---|---|---|
| Backend business logic | **97%** | 39 models, 46 services, 11 modules, 20 route files. Every marketplace domain implemented and exercised end to end. |
| Web client | **85%** | 64 routes, all modules compile and serve. Zero browser-level verification exists. |
| Mobile | **80%** | 40 screens across customer, vendor, B2B and affiliate. Typecheck and 58 tests pass. No binary has ever been built. |
| **External integrations** | **25%** | Four rails connect this system to the world. **Only push has a real implementation.** |
| Operations | **55%** | Deployment documented in detail. No CI, no error tracking, no scheduler. |

**Overall: ~85%.** The missing 15% is almost entirely at the edges — the places
where this system touches money, mail and browsers.

---

## 2. What is missing

### The blocker

**No payment, payout or email provider exists.** Each rail has a contract, a
registry and a mock, and nothing else:

```
payment/providers/            index.js  mock.provider.js
payout/providers/             index.js  mock.provider.js
notification/providers/       index.js  mock.provider.js
notification/pushProviders/   index.js  mock.provider.js  expo.provider.js  ← real
```

This is **code that does not exist**, not configuration that is unset.
`server/.env.example:134` states it plainly: *"To add a real gateway, write one
module against provider.contract.js, register it in providers/index.js, and name
it here."* Setting `PAYMENT_PROVIDER=razorpay` resolves to nothing — the registry
holds one key.

In production all three refuse their mock, so the platform boots, the storefront
serves, carts fill, and then checkout, payout and email each throw. No money in,
no money out, no order confirmation sent.

The absence is deliberate and the reasoning is sound. From
`payment/providers/index.js`:

> There is deliberately no half-written Razorpay or Stripe module in this
> directory. An unfinished integration that looks finished is how a system ends
> up confirming orders nobody paid for.

That constraint governs how the gap is closed: a provider written without being
exercised against a real sandbox is worse than no provider, because it lets
production boot while pretending to charge people.

### Everything else

| Gap | Risk | Why it matters |
|---|---|---|
| Storefront latency at 100k products | **P1** | Measured, not estimated — see §2.1. |
| No CI pipeline | **P1** | 1,278 tests exist and nothing runs them automatically. No `.github`, `.gitlab-ci.yml`, `.circleci` or `Jenkinsfile`. |
| No browser E2E | **P1** | 64 routes with no UI regression coverage. A broken lazy import reaches production undetected — this repository has already had one. |
| No error tracking | **P2** | No Sentry, OpenTelemetry, pino or winston in any `package.json`. The first sign of a production fault would be a customer reporting it. |
| No scheduler | **P2** | Eight sweeps exist as idempotent functions. Without a one-minute cron on `POST /admin/notification-deliveries/process`, **no email is ever sent**. Documented as the operator's job. |
| Provider network timeout | **P2** | Neither payment nor payout contract requires one. Node's `fetch` has no default, so the first live gateway can hang a handler indefinitely. |
| Cloudinary path untested | **P2** | Real SDK, credential-gated, but upload / private delivery / MIME checks have never run end to end. |
| Android + iOS binaries | **P2** | Never compiled. No JDK, no Android SDK, no macOS on the development host. |
| Mobile quotation comparison | P3 | `useCompareQuotations` exists; no screen calls it. |
| Mobile counter-offer | P3 | `useCounterQuotation` exists, unrendered, scope undocumented. |
| Stale push stub | P3 | `push.ts:138` claims a backend seam is missing. It exists. |
| `product.service.js` §8 header | P3 | "MUTATIONS — declared, not implemented" sits above nine implemented functions. |
| README status | P3 | Claims two modules and 186 tests. There are eleven and 1,278. |
| Expo packages | P3 | Four packages one patch behind the SDK. |

### 2.1 The storefront gets slow before it gets big

`npm run perf:scale` boots its own in-memory replica set, seeds 100,000
products and drives the **real** search service. Result:

```
avgObjSize ~921 bytes · the facet sort handles ~88 MB

query plans          every hot path index-served, 24 examined for 24 returned
                     COLLSCAN: none

listing, newest      1,898 ms
listing, price_asc   2,029 ms
listing, price_desc  2,224 ms
deep pagination      2,381 ms   (page 2,083 of 4,167)
memory exception     none
```

**The `allowDiskUse` fix works and is not enough.** It converts a hard
`QueryExceededMemoryLimitNoDiskUseAllowed` failure into a two-second response,
which is the right emergency behaviour and the wrong steady state. A storefront
page that takes two seconds to sort is a storefront people leave.

The cause is structural, not a missing index: the listing sorts inside `$facet`,
and a `$sort` in a facet sub-pipeline can never use an index however many exist.
At 10,000 products this costs 7 ms and does not matter. At 100,000 it costs two
seconds.

The real fix is to take the sort out of the facet — run the count as its own
query, or move to keyset pagination so the sort is index-served and the skip
disappears. That is a change to the shape of one pipeline, not to any contract,
and it should be scheduled **before** the catalogue reaches five figures rather
than after.

---

## 3. What is already sound

Verified rather than assumed, so that the work below does not disturb it.

- **Architecture.** 201 files, 883 import edges, **zero cycles** — computed, not
  claimed. One `Product`, one `Order`, one `Payment`, one `Inventory`, one
  `Payout`. No B2B/B2C model pair anywhere. The eleven module-to-module imports
  are all `*.validation.js`, which is the documented "one schema, both
  audiences" pattern.
- **Money.** Integer minor units end to end. No float arithmetic in any money
  path on either side of the wire; the single `toFixed` on the server exists to
  keep a float *out* of a multiplication.
- **Tenancy.** Cross-tenant isolation held across every probe — vendor to
  vendor, customer to customer, affiliate to affiliate, non-admin to admin, on
  reads and writes alike.
- **Concurrency.** A real race for the last two units oversold nothing. Two
  concurrent dispute resolutions refunded exactly once.
- **Configuration gate.** Fifteen realistic misconfigurations, all caught at the
  correct layer.
- **Data integrity.** 45 unique constraints and 13 partial indexes, enforced at
  the database rather than only in code.

---

## 4. Recommended execution order

Ordered by what unblocks the most, not by phase number.

| # | Work | Unblocks | Effort |
|---|---|---|---|
| 1 | **Commit the three verified fixes** already in the working tree | a clean baseline for everything after | minutes |
| 2 | **CI pipeline** | every subsequent change is verified automatically instead of by hand | hours |
| 3 | **Payment provider**, written against the contract, gated so it cannot serve production until a human confirms a sandbox transaction | taking money — the actual blocker | days, gated on credentials |
| 4 | **Email provider** | order confirmations, password flows, every notification that leaves the building | days, gated on credentials |
| 5 | **Payout provider** | paying sellers; balances already accrue correctly and are simply unwithdrawable | days, gated on credentials |
| 6 | **Browser E2E** | catches the class of defect that reaches users first | hours to start, ongoing |
| 7 | **Observability** | knowing a payment failed before a customer tells you | hours |
| 8 | **Mobile completion + builds** | the app stores | days, needs macOS for iOS |
| 9 | **Operator checklist** | the deploy itself | hours |

Items 3, 4 and 5 each depend on a commercial relationship — a merchant account,
a verified sender domain, a payout agreement. **They cannot be completed by
writing code alone**, and the schedule should say so.

---

## 5. Risk level

**Current: HIGH for launch, LOW for the code.**

The codebase is in good shape. The risk is entirely that the three unwritten
integrations are the last thing anyone builds and the first thing every customer
touches — and that they are written under launch pressure, against the one
constraint this repository has been careful about from the beginning: an
integration that looks finished and is not.

Mitigation, applied to every provider added from here:

1. The module ships **disabled**. A provider is not registered for production
   use until a recorded sandbox transaction proves it.
2. Every provider carries an explicit network timeout.
3. Idempotency, signature verification and the UNKNOWN rule are inherited from
   the existing contract rather than re-invented per provider.

---

## 6. Answering the question directly

**Can this marketplace go live today?** No — you cannot charge a customer.

**Is the code ready?** Substantially, yes. The business logic, the money
arithmetic, the tenancy boundaries and the failure handling are all built and
tested. What is missing is the wiring to the outside world, and the operational
scaffolding that tells you when that wiring breaks.
