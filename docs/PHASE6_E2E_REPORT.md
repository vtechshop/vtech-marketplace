# Phase 6 — browser end-to-end coverage

Closing the largest remaining verification gap: 64 web routes with no
browser-level check of any kind.

Three defects were found. All three are fixed, each with a regression test that
fails without the fix. One of them — **E2E-3** — was a production defect that
made the storefront unable to sell anything.

---

## 1. What this suite is for

The backend already proves the business logic — 1,278 tests, and
`docs/RELEASE_READINESS.md` §3 names the API journey suites as the smoke
sequence. Re-asserting "a paid order settles correctly" through a browser would
be slower, flakier, and no more true.

So these specs assert what **only a browser can tell you**:

- the route renders at all, rather than a blank page or an error boundary
- the lazily-imported chunk actually loads — this project has shipped a broken
  dynamic import before
- the console stays clean
- no API call behind the page fails
- the page shows the data it fetched
- forms submit, and the result appears

Every page carries two recorders. The **network** recorder sees every `/api/`
response with its URL and status; the **console** recorder sees thrown
JavaScript. Each judges only what it can identify — the browser's generic
"Failed to load resource" line carries no URL, so it is left to the network
recorder, which has both.

The fifth item on that list was added because of E2E-3, and is the reason it was
caught. Everything else on the list was green while the product page was empty.

---

## 2. The stack

Self-contained, deliberately. A browser suite that only runs when somebody has
already started Docker, Mongo, the API and Vite by hand is a suite that runs on
one laptop and never in CI.

```
tests/e2e/global-setup.mjs
  └─ server/scripts/e2e/mongo-daemon.mjs   in-memory single-node replica set
  └─ server/src/server.js                  the real API, ephemeral port 5099
  └─ server/scripts/seed-demo.js           the project's OWN seeder
playwright.config.js webServer
  └─ vite --port 5199 --host 127.0.0.1     pointed at the API above
```

Boots cold in about 60 seconds and leaves nothing behind.

Four decisions worth recording:

**The seeder is reused, not rewritten.** `npm run seed:demo` already creates
every role, takes two sellers through the real approval flow, publishes products
and registers affiliates — through the API, with its guards in place. A browser
suite with a private fixture builder would drift from it within a week.

**`mongodb-memory-server` stays a server dependency.** The client spawns
`scripts/e2e/mongo-daemon.mjs` and reads one line. It never learns how the
backend stores things, and there is no second copy of a binary-downloading
package in a second lockfile.

**Vite is pinned to IPv4.** `--host 127.0.0.1` is not cosmetic: Vite otherwise
binds `[::1]` only, and a readiness probe against `127.0.0.1` is refused while
the server is perfectly healthy. The run then fails with a `webServer` timeout
that says nothing about the application. This exact confusion has already cost
this project a debugging session.

**Authentication is never bypassed.** Every role signs in by typing into the
real login form. Seeding a token into storage would be faster and would stop
testing the one thing a browser suite is for: that a person can actually get in.

---

## 3. FINDING E2E-1 — the development server cannot sign anybody in

**Severity: P2. Development-only.** Production users unaffected — and almost
certainly why no browser coverage existed before now: you cannot log in on the
dev server, so nobody could write a test that did.

### Reproduction

```
npm run dev
open http://localhost:5173/login
```

The page renders the shell and stops at "Loading…". No form, no inputs, ever.
Measured at 2s, 5s, 10s and 20s — identical.

### Root cause

`client/src/features/auth/AuthProvider.jsx`. Two individually correct guards
combine into a state nobody settles.

Instrumented trace from the failing run:

```
[E2E-DEBUG] effect run, restoreAttempted= false     mount 1, request starts
[E2E-DEBUG] cleanup — cancelled set true            StrictMode unmount
[E2E-DEBUG] effect run, restoreAttempted= true      StrictMode remount
[E2E-DEBUG] early return                            no second request
[E2E-DEBUG] catch, cancelled= true  err= Refresh token missing
inputs on page: 0
```

1. The effect starts `restoreSession()` and sets `restoreAttempted.current = true`.
2. StrictMode unmounts; the cleanup sets that closure's `cancelled = true`.
3. StrictMode remounts. `useRef` **survives** the remount, so
   `restoreAttempted.current` is still `true` and the effect returns early —
   correctly refusing to fire a second refresh, which would trip the backend's
   token-reuse detection.
4. The original request settles. Its handler sees `cancelled === true` and
   returns without calling `setStatus`.
5. `status` stays `'loading'`. `GuestRoute` renders `PageLoader` for ever, and so
   does every other gated route.

### Proof that it is StrictMode, and therefore development-only

Disabling `<StrictMode>` in `main.jsx` and changing nothing else:

```
inputs on /login: 2
body: … Sign in · Access your marketplace account. · Email* · Password …
```

The form renders immediately. StrictMode double-invokes effects **only in
development**; a production build runs the effect once, `cancelled` stays false,
and the catch settles the status correctly. `main.jsx` was restored immediately
after this measurement.

### The fix — applied

Share the in-flight promise instead of blocking the second subscriber. It keeps
the single-flight property the existing comment cares about — one refresh call,
never two — while letting every mount settle its own state:

```js
const restorePromise = useRef(null);

useEffect(() => {
  let cancelled = false;
  restorePromise.current ??= authApi.restoreSession();   // one call, shared

  restorePromise.current
    .then((payload) => { if (!cancelled) { … } })
    .catch(() => { if (!cancelled) { … } });

  return () => { cancelled = true; };
}, []);
```

The second mount subscribes to the same promise with its own `cancelled = false`,
so whichever mount survives is the one that settles the status.

**Regression cover:** every one of the 49 specs in `02-roles` signs in through the
real form under StrictMode. The whole suite fails if this regresses.

---

## 4. FINDING E2E-2 — every page scrolled sideways on a phone

**Severity: P2. Production-affecting**, on the majority of a marketplace's
traffic.

### Symptom

At a 390px viewport — an iPhone 14 — `/products` overflowed by 42px:

```
document.documentElement.scrollWidth  432
document.documentElement.clientWidth  390
```

Signed out, with only two navigation links on the page. Signed in the navbar
carries ten links plus a name, role badges, a bell, a cart and a sign-out
button, and the overflow was an order of magnitude worse — measured by
reverting the fix and re-running:

| Page | Role | Overflow at 390px |
|---|---|---|
| `/products` | signed out | 42px |
| `/orders` | customer | **506px** |
| `/vendor/products` | vendor | **586px** |
| `/admin/dashboard` | admin | **771px** |

At 771px the page is nearly three times the width of the screen showing it.

### Root cause

`client/src/components/layout/Navbar.jsx`. The bar is one flex row — brand,
link list, auth cluster — and the link list was `flex flex-1` with no
`min-w-0`.

A flex item will not shrink below its content's intrinsic width unless it is
told it may. Without `min-w-0` the list refused to shrink, the row stayed wider
than the viewport, and because the navbar is in `AppShell` **every page on the
site** inherited the overflow.

### The fix — applied

`AdminNav` had already solved exactly this, one file away:

```jsx
className="overflow-x-auto border-b border-border-subtle bg-surface"
```

So the navbar now does the same rather than inventing a second answer: the link
list gets `min-w-0 … overflow-x-auto`, its items `shrink-0 whitespace-nowrap`,
and the brand and auth clusters `shrink-0` so the list is what absorbs the
shrink. Above the width where the links fit, nothing changes.

A hamburger menu would be the richer answer. It is also a new component and a
new interaction pattern, which is a design change and not a hardening one — the
defect here is that the page scrolls sideways, and that is what was fixed.

### Regression cover

Four viewport specs, chosen so the hard cases are covered rather than the easy
one:

| Spec | Why |
|---|---|
| `/products` signed out | the original reproduction |
| `/orders` as customer | the signed-in navbar, ten links |
| `/vendor/products` as vendor | signed-in navbar **and** a wide data table |
| `/admin/dashboard` as admin | signed-in navbar **and** `AdminNav` below it |

All four were confirmed to fail against the reverted navbar and pass against
the fix; the numbers in the table above are from that run.

---

## 5. FINDING E2E-3 — the product detail page rendered an empty product

**Severity: P1. Production-affecting.** Not a test artefact, not
development-only: application code that ships, on the page where every purchase
begins. **Nothing could be bought through the web storefront.**

Found by the checkout journey spec — the first automated check in this
repository that ever pressed **Add to cart**.

### Symptom

`POST /api/v1/customer/cart/items` sent with no `productId`:

```
-> POST /api/v1/customer/cart/items
<- 422 {"success":false,"message":"Request validation failed",
        "code":"VALIDATION_ERROR",
        "errors":[{"field":"body.productId",
                   "message":"Invalid input: expected string, received undefined"}]}
```

The page then showed the API's own message, "Request validation failed", and the
cart stayed empty.

### It was worse than one broken button

The rendered page, read back from the browser during the failing run:

```
All products /  No image available  —  Request validation failed
Quantity  Add to cart  Save for later
SKU        SOLD IN  —
RETURNS Not returnable   REPLACEMENT Not available
Related products  GRIPSAFE … ₹399.00 …
```

Every field belonging to the product was blank — **no name, no price, no image,
no SKU, no breadcrumb**. Only the *related products* strip carried real data,
because it is fetched by a different call that unwraps correctly. The page
looked half-populated rather than broken, which is why it survived.

### Root cause

`client/src/features/catalog/catalog.api.js` — one missing unwrap.

The shared axios interceptor strips the `{ success, message, data }` envelope
down to `data`. The catalogue detail endpoint nests one level further:

```js
// server/src/modules/catalog/catalog.controller.js:29
return sendSuccess(res, { message: 'Product fetched', data: { product } });
```

Verified against the running API:

```
ENVELOPE KEYS: success,message,data
DATA KEYS:     product
PRODUCT KEYS:  id,seller,name,slug,brand,sku,…
PRODUCT ID:    {"id":"6a9bb9891ee52a4bb7b29ce3","name":"RivalTech Welding Gloves"}
```

So `useProduct` resolved to `{ product: {…} }`, and `ProductDetail` used it as
if it were the product. `product.name`, `product.b2c`, `product.media` and
`product.id` were all `undefined`. `ProductActions` sent that `undefined` id,
and the server correctly refused it.

**The server is not at fault.** It returns a well-formed, complete product. The
client threw it away.

### Why nothing caught it

- The backend suite tests the endpoint, and the endpoint is correct.
- The client has no unit test that reads a field off a product detail response.
- `undefined` renders as empty string in React — no crash, no console error, no
  failed request. **Every existing signal stayed green.**
- The earlier public spec asserted the detail route rendered, its console was
  clean, and its text exceeded 120 characters. All three were true. The related
  products strip supplied the characters.

### The fix — applied

```js
export function getProduct(productId) {
  return api.get(ENDPOINTS.catalog.productById(productId)).then((data) => data.product);
}
```

One line, matching the established convention — `cart.api.js` already writes
`.then((data) => data.cart)` for exactly this reason. No server change, no
contract change, no schema change.

### Regression cover

The length check was the assertion that let this through, so it was replaced
with one that reads the fields the page exists to show:

```js
const id = page.url().match(/\/products\/([0-9a-f]{24})/)[1];
const { data } = await (await page.request.get(`/api/v1/catalog/products/${id}`)).json();
await expect(page.getByRole('heading', { name: data.product.name })).toBeVisible();
await expect(page.locator('body')).toContainText(/₹\s?[\d,]+/);
```

The page is now judged against what the API actually returned for that product,
not against a character count. Confirmed by reverting the one-line fix and
re-running: both the public detail spec and the checkout journey fail, and both
pass again with the fix restored. The checkout journey additionally waits for the
"Added to your cart" confirmation and asserts checkout does not show the
empty-cart state, so a silent 422 fails the run instead of passing it.

---

## 6. Was E2E-3 one bug or a pattern? — a repo-wide sweep

A single missing unwrap is a typo. The same mistake in thirty places is an
architecture problem, and the difference matters more than the fix. So the whole
client was swept for the defect class.

**Method.** The Express router tree was walked from `server/src/routes/v1/index.js`
through every nested `router.use()` to recover 196 real routes and the controller
handler behind each. Each handler's `sendSuccess` payload was classified as flat
or nested, and every `api.get/post/put/patch/delete` call site in `client/src`
was matched to its handler through `endpoints.js`. Where a handler nests under a
single key, the sweep asks whether anything reads that key.

**Result.**

| | |
|---|---|
| Routes recovered from the router tree | 196 |
| Client call sites | 138 |
| Matched to a handler | 74 |
| Of those, nesting under a single key without unwrapping at the call site | 33 |
| Genuine defects among them | **0** — all 33 read the key in their consumer |

Every one of the 33 was checked by hand. They fall into two groups:

- **Mutations whose result is discarded** (the majority). `useB2BMutation` and
  its siblings pass `onSuccess: () => invalidateQueries(...)` and never touch
  the payload; the components read `isPending` and `error` only. Nothing to
  unwrap because nothing is read.
- **Reads that unwrap in the consumer instead of the wrapper** — verified
  individually:
  - `Payment.jsx:77` — `paymentData?.payment ?? null` ✅
  - `AffiliatePayouts.jsx:199` — `const { balance, destination } = balanceQuery.data` ✅
  - `AffiliateCommissions.jsx:222` — `const { commission } = data` ✅
  - `VendorOnboarding.jsx:268` — `const { url } = await documentLink.mutateAsync(id)` ✅
  - `ProductDetail.jsx:214` — `related?.products?.length` ✅
  - `ProductList.jsx:211` — `categoryData?.categories?.length` ✅

**Coverage, honestly.** 64 of the 138 call sites could not be matched to a
handler by the static resolver — mostly parameterised admin and customer
sub-routes whose mounts it does not reconstruct. Those were **not** covered by
this sweep. They are covered by the route suite in §7 only to the extent that a
completely blank page fails `expectRendered`; a page that renders chrome around
empty data would still pass, exactly as the product page did. Extending the
sweep, or asserting rendered fields per detail route, is the way to close that —
recorded here rather than claimed as done.

**Conclusion: E2E-3 was a single omission, not a systematic misunderstanding.**
Its siblings in the same file get it right. That is why the fix is one line and
not a refactor of the interceptor.

---

## 7. Coverage

66 specs, serial, one shared seeded database.

| Suite | What it covers | Specs |
|---|---|---|
| `00-stack` | API health, DB connection, Vite proxy, seeded catalogue, all six roles sign in through the real form | 10 |
| `01-public` | `/`, `/products`, search with results and with none, product detail **and its fields**, 404, gated-route redirect, 390px viewport | 7 |
| `02-roles` | every gated route opened by its owning role; the deliberate `/vendor/payouts` redirect; the checkout journey; three signed-in mobile viewports; two role-boundary probes | 49 |

Routes opened as their real owner: **42**.

| Role | Routes |
|---|---|
| Customer | dashboard, cart, orders, wishlist, profile, addresses, notifications |
| Vendor | account, dashboard, products, new product, inventory, B2B orders, B2B RFQs, B2B disputes, settlements, ads |
| B2B buyer | procurement, RFQs, new RFQ, orders, disputes |
| Affiliate | dashboard, commissions, payouts |
| Admin | console, dashboard, users, sellers, products, orders, inventory, disputes, B2B, settlements, payouts, reconciliation, ads, audit, notification templates, notification delivery, settings |

Each is judged on four questions a browser can answer and an API test cannot:
the chunk loaded, something rendered, the console stayed quiet, no API call
behind the page failed.

**What this suite deliberately does not do.** It does not re-test business
logic. Money arithmetic, settlement, commission reversal, inventory invariants
and RBAC enforcement are proved by the backend suite against the database, which
is the only place they can be proved. Two role-boundary probes are included as a
smoke check that the browser respects the same boundaries — not as a
substitute for the server-side tests.

---

## 8. CI

A fourth job, `Browser E2E`, in `.github/workflows/ci.yml`. Separate from
`Frontend` on purpose: it needs the **server's** dependencies too, and a suite
that heavy should not delay the signal from a lint or a build.

- Ubuntu, Node 22, same pinning as the other jobs
- three caches — npm, the mongod binary, and `~/.cache/ms-playwright` keyed on
  the Playwright version rather than on an unrelated lockfile hash
- `npx playwright install --with-deps chromium` — the system libraries live
  outside the cache, so that step runs on a hit too; only the download is skipped
- `retries: 1` and `forbidOnly` under CI, both already in the config
- the HTML report, traces and `results.json` uploaded on **every** run,
  `if-no-files-found: ignore`, 14-day retention
- 30-minute timeout

`client/test-results/` is gitignored: the specs and the config are tracked, the
evidence a run leaves is not.

---

## 9. Verification

| Gate | Command | Result |
|---|---|---|
| Backend | `server: npm test` | ✅ **1,278 passed** in 37 files, 21.2 min, exit 0 |
| Frontend lint | `client: npm run lint` | ✅ clean |
| Frontend build | `client: npm run build` | ✅ built, `dist/index.html` + `dist/assets` present |
| Browser E2E | `client: npm run test:e2e` | ✅ **66 passed**, 5.4 min, exit 0 |

The browser run is serial on one worker against one seeded database, cold-booted
per run. 5.4 minutes of tests behind about a minute of stack boot.

### The regression tests were verified against the defects

A regression test that has never seen the bug proves nothing. Each fix was
reverted and the specs re-run:

| Reverted | Specs run | Result |
|---|---|---|
| `getProduct` unwrap (E2E-3) | public detail + checkout journey | **2 failed** — pass with the fix |
| navbar `min-w-0` / `overflow-x-auto` (E2E-2) | four viewport specs | **4 failed** — pass with the fix |

Both files were restored immediately afterwards and the full suite re-run green.

One lint fix was needed to add this suite: oxlint's `react/rules-of-hooks` reads
Playwright's fixture parameter — which is named `use` and is called — as React's
`use` hook escaping a component, and reported two errors describing nothing
real. The rule is disabled for `tests/e2e/**` only, via an override, so it keeps
its teeth everywhere it applies. These files are Node, not React.

---

## 10. Artefacts on failure

`trace: retain-on-failure`, `screenshot: only-on-failure`,
`video: retain-on-failure`. A green run leaves an HTML report and nothing else;
a red one leaves a screenshot, a video, and a trace that opens with
`npx playwright show-trace`, or `npm run test:e2e:report`.

---

## 11. Production risk rating

| Area | Before this phase | After | Why |
|---|---|---|---|
| Web purchase flow | **CRITICAL** | **LOW** | E2E-3 made the storefront unable to sell. Fixed, and now asserted end to end |
| Mobile web | **HIGH** | **LOW** | every page scrolled sideways on a phone. Fixed, four viewports asserted |
| Route availability | **HIGH** | **LOW** | 64 routes had no browser check; 42 gated routes now open as their owner every run |
| Development velocity | **HIGH** | **LOW** | E2E-1 made every authenticated route unreachable on the dev server |
| Envelope-unwrap defects | unknown | **MEDIUM** | one found and fixed; 74 of 138 call sites swept clean; 64 unswept (§6) |
| Release confidence | **MEDIUM** | **MEDIUM-HIGH** | the browser layer is covered. The provider gap in `docs/FINAL_PRODUCTION_GAP_REPORT.md` is unchanged by this phase and still governs the go-live decision |

### What this phase does not change

E2E-3 is a reminder rather than a reassurance: a page can return 200 on every
request, log nothing, render, and still be broken. The suite now catches that on
the product page and on 42 routes' worth of chrome. It does not yet assert
rendered fields on every detail route, and §6 records 64 call sites the sweep
could not reach.

The P0 in `docs/FINAL_PRODUCTION_GAP_REPORT.md` — no real payment, payout or
email provider modules exist — is untouched by this phase and remains the
blocking item for go-live.
