# Architecture

## Repository shape

One Git repository, two independently deployable applications.

```
marketplace/
├── client/     → Vercel   (root directory: client)
├── server/     → Render   (root directory: server)
└── docs/
```

They deploy separately but share a repo, because the role and permission lists must stay
in sync between them and a single PR is the only reliable way to guarantee that.

---

## Module ownership

Two engineers build this, and the directories below are divided between them by **market
side** — not by layer, and not by channel. Person 1 owns the **demand** side: customer,
B2C shopper, B2B buyer. Person 2 owns the **supply and platform** side: vendor, affiliate,
sponsor, super admin, and every admin capability. So `modules/b2b-buyer/` and
`modules/vendor/` are two owners of the same business domain rather than one person's
"B2B feature".

**The rule that settles every boundary: whoever owns the CREATE action owns the model and
the core service.** The other engineer builds only their own audience's endpoints,
controllers and UI on top of it. The buyer creates the RFQ, so `rfq.service.js` is Person
1's and the vendor's inbox calls it. The vendor issues the quotation, so
`quotation.service.js` is Person 2's and the buyer's comparison screen calls it. Either
way there is one model and one core service per domain — never a `BuyerRFQ` alongside a
`VendorRFQ`.

That is what lets a domain appear in both trees without the feature-slice layout breaking
down: the slice is the unit of *audience*, the core service under it is the single unit of
*state*. Transitions live in that service, never in a controller, so both sides move a
record through the same code. Cross-service reads return frozen DTOs instead of Mongoose
documents, which makes a read-only dependency structurally read-only rather than merely
agreed — `Product` is the worked example: Person 2 owns the catalog, Person 1 reads it
through the DTO.

The per-domain table, the shared files and the frozen contracts are in
[MODULE_OWNERSHIP.md](MODULE_OWNERSHIP.md), with the product contract itself in
[PRODUCT_SERVICE_CONTRACT.md](PRODUCT_SERVICE_CONTRACT.md).

---

## Backend

```
server/
├── migrations/                Index builds — every new model is added here
│   └── 001-initial-indexes.js
├── scripts/
│   ├── smoke-test.js          End-to-end auth + RBAC verification
│   ├── create-admin.js        Bootstrap the first ADMIN
│   └── migrate.js             Applies migrations — run it as a release step
├── tests/                     Vitest — unit · integration · contract
└── src/
    ├── config/                Everything read from the outside world
    │   ├── env.js             The ONLY place process.env is read
    │   ├── database.js        Mongoose connect / disconnect / status
    │   ├── cloudinary.js      SDK init
    │   ├── storage.js         Public CDN assets vs signed private ones
    │   └── logger.js          Structured logging
    ├── constants/
    │   ├── roles.js           ROLES enum
    │   ├── permissions.js     PERMISSIONS + the role→permission matrix
    │   ├── status.js          Status vocabularies, one spelling each
    │   └── httpStatus.js      Status codes and stable error codes
    ├── middleware/
    │   ├── authenticate.js    Verify token → req.user, req.auth
    │   ├── authorize.js       authorize() / requireRole() / requireSelfOr()
    │   ├── sellerContext.js   Seller scope + cross-seller isolation
    │   ├── validate.js        Zod validation → req.validated
    │   ├── sanitize.js        Strip Mongo operators
    │   ├── rateLimiter.js     Global + strict auth limiter
    │   ├── upload.js          Multer, memory storage
    │   ├── notFound.js        Terminal 404
    │   └── errorHandler.js    The single exit point for every failure
    ├── models/
    │   ├── User.js            One account model, roles[]
    │   ├── RefreshToken.js    One document per session, hashed + rotating
    │   ├── SellerProfile.js   The seller's business identity — frozen
    │   ├── Product.js         One product, both channels — frozen
    │   ├── AuditLog.js        Append-only; update and delete are rejected
    │   └── Migration.js       Ledger of applied migrations
    ├── modules/               Feature slices
    │   ├── auth/              routes · controller · service · validation
    │   └── users/             routes · controller · validation
    ├── routes/v1/index.js     Every module mounted here, nowhere else
    ├── services/              Core services — outside every feature module
    │   ├── product.service.js Vendor catalog; reads return a frozen DTO
    │   └── auditLog.service.js
    ├── utils/
    │   ├── ApiError.js        Operational errors with status + code
    │   ├── ApiResponse.js     Success envelope + pagination
    │   ├── asyncHandler.js    Promise → next(error)
    │   ├── money.js           Integer minor units, everywhere
    │   ├── stateMachine.js    Declared transitions, asserted before a write
    │   ├── withTransaction.js Multi-document atomicity (replica set required)
    │   ├── token.js           Sign/verify/rotate, cookie options
    │   └── uploadToCloudinary.js
    ├── app.js                 Express app — no listen()
    └── server.js              Connect DB → listen → graceful shutdown
```

### Why it is shaped this way

**Feature slices, not layer folders.** A module owns its routes, controller, service and
validation in one directory. Adding the vendor module means adding `modules/vendor/` and
one line in `routes/v1/index.js` — not touching four sibling folders. At the scale this
marketplace is heading for, `controllers/` with sixty files in it stops being navigable.
A slice is also the unit of ownership: one engineer's audience endpoints live entirely
inside their own module directory, guarded by their own permissions.

**Core services live in `src/services/`, outside every module.** A two-sided domain has one
model and one core service, and each side adds only its own audience endpoints on top of it.
Putting `product.service.js` inside `modules/vendor/` would force the buyer's screens to
import from the other engineer's slice; `src/services/` is the neutral ground both may
depend on. Reads across that boundary return frozen DTOs, never Mongoose documents.

**`npm run migrate` is a release step, not a boot step.** `config/database.js` sets
`autoIndex: !isProduction`, because building indexes implicitly on boot is how a deploy
stalls behind a foreground index build — which also means production creates no index at
all unless something else does. `migrations/` is that something else; both engineers add
each new model to it, or production ships without the indexes its queries assume.

**`config/env.js` is the only reader of `process.env`.** It validates with Zod and exits
at boot on a bad value. A missing variable becomes a readable startup error instead of
`undefined` reaching a JWT signing call in production.

**`app.js` never calls `listen`.** Tests import the app and drive it in-process. That is
what makes `scripts/smoke-test.js` possible without a running server.

**One error exit.** Controllers throw; `errorHandler.js` translates. Mongoose validation
errors, duplicate-key errors, Multer limits, malformed JSON and stray `TypeError`s all
leave as the same JSON shape. `isOperational` decides whether the message is shown or
replaced with a generic one, so internals never leak.

**Permissions, not roles, at the route.** See [RBAC.md](RBAC.md).

### Request lifecycle

```
request
  → request id            (correlation for logs and error responses)
  → helmet                (security headers)
  → CORS                  (origin allowlist, credentials on)
  → compression
  → body parsers          (1MB cap)
  → cookie parser
  → sanitize              (strip $ and . keys)
  → morgan                (request log)
  → rate limiter
  → route
      → authenticate      (bearer token → req.user)
      → authorize         (permission check)
      → validate          (Zod → req.validated)
      → controller        (thin) → service (logic) → model
  → notFound              (unmatched)
  → errorHandler          (single exit)
```

Order is load-bearing. Sanitising runs after parsing and before any handler can reach the
database. Rate limiting runs after logging so blocked requests are still recorded.

---

## Frontend

```
client/src/
├── api/
│   ├── client.js          axios instance, token attach, refresh-and-retry
│   └── endpoints.js       Every API path in one file
├── app/
│   ├── providers.jsx      ErrorBoundary → QueryClient → Auth
│   └── router.jsx         The whole route tree
├── components/
│   ├── ui/                Button, Input, Select, Card, Badge, Alert, Spinner
│   ├── layout/            AppShell, Navbar, Footer, Container
│   └── feedback/          ErrorBoundary, PageLoader, EmptyState
├── config/env.js          The ONLY place import.meta.env is read
├── constants/roles.js     Mirror of the backend enums
├── features/auth/         auth-context, AuthProvider, useAuth, auth.api
├── hooks/
├── lib/
├── pages/
├── routes/                ProtectedRoute, GuestRoute, RoleRoute
└── styles/index.css       Tailwind + design tokens
```

**`components/` is generic, `features/` is domain.** Anything in `components/ui` knows
nothing about the marketplace and could be lifted into another project. Anything that
knows what a vendor is belongs in `features/`.

**Route guards are components, not checks inside pages.** `ProtectedRoute`, `GuestRoute`
and `RoleRoute` wrap route subtrees in `router.jsx`, so access rules are visible in the
route manifest rather than buried in a `useEffect` on page 40.

**Lazy loading per route.** A vendor never downloads the admin bundle. `Home` is eager
because it is the landing page; everything else is `lazy()`.

---

## Authentication

```
POST /auth/login
  → access token  (JWT, 15 min)  in the JSON body → kept in JS memory
  → refresh token (opaque, 30 d) in an httpOnly cookie → unreadable by scripts
```

**Why the access token is not in localStorage.** Anything in localStorage is readable by
any script that gets onto the page. Holding it in a module variable means an XSS payload
has to exfiltrate it during its own execution rather than simply reading it back later.
Losing it on reload is fine — the refresh cookie restores the session on boot.

**Why the refresh token is not a JWT.** A JWT is valid until it expires, which makes
revocation impossible without a denylist. The refresh token is a random 96-character
string stored HMAC-hashed in Mongo, so "sign out everywhere" is one `updateMany`, and a
database leak yields no usable tokens.

**Rotation and reuse detection.** Every refresh issues a new token and revokes the old
one. Presenting an already-revoked token means someone kept a copy — the backend then
revokes every session for that user. The frontend's single-flight refresh queue exists
precisely because of this: five concurrent 401s must produce one refresh call, not five.

**`tokenVersion`** on the user document invalidates every outstanding access token at
once, without a denylist. It is bumped on password change, role change and forced logout.

**Suspension takes effect immediately.** `authenticate` re-reads the user on every
request rather than trusting the token payload — one indexed lookup for correctness.

---

## Deferred by design

Not built yet, and where each will go when it is:

| Concern | Where |
|---|---|
| Email verification | `modules/auth/` + the email provider in `services/notification/providers/` |
| Vendor KYC, B2B company data, affiliate payouts | Separate profile collections referencing `User` — `SellerProfile` is the first and sets the pattern |
| Client-side tests | `client/src/**/*.test.jsx` — the server suite already runs from `server/tests/` |
| Background jobs (payouts, digests) | A separate worker process, same models |
| Caching | Redis, in front of `service` functions |
| Observability | Swap `config/logger.js` for pino + a transport |
