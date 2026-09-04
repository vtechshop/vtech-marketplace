# Multi-Vendor Marketplace

Production-ready base architecture. **No business features are implemented yet** — this
repository currently contains the foundation the marketplace modules will be built on.

| | Stack | Deploys to |
|---|---|---|
| `client/` | React 19 · Vite 8 · Tailwind 4 · React Router 7 · TanStack Query | Vercel |
| `server/` | Node 22 · Express 5 · Mongoose 9 · Zod 4 | Render |
| Database | MongoDB (Atlas) | — |
| Media | Cloudinary | — |

## Quick start

```bash
# 1. Backend
cd server
cp .env.example .env          # then fill in MONGODB_URI and the two JWT secrets
npm install
npm run dev                   # http://localhost:5000

# 2. Frontend (new terminal)
cd client
cp .env.example .env          # defaults are fine for local development
npm install
npm run dev                   # http://localhost:5173
```

Open <http://localhost:5173>. The home page runs a live API health check — if the
**Backend connectivity** card is green, the whole stack is wired up correctly.

Generate the two JWT secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

## Verify the foundation

```bash
cd server && npm test
```

Runs the whole suite on an in-memory MongoDB — money arithmetic, state machines, the
permission matrix, audit logging, transaction atomicity, cross-seller ownership isolation,
the `Product` schema, and the specs that lock the `productService` contract and its DTO.
It needs no database of your own. The in-memory instance is booted as a **single-node
replica set** rather than a standalone, because a standalone mongod rejects transactions
outright — which would leave every atomic inventory and settlement path untestable until
production.

```bash
cd server && npm run smoke
```

Walks the full auth and RBAC path against your real database — register, login,
authenticated read, permission denial, refresh-token rotation, stolen-token detection,
logout — and cleans up after itself. Run it after touching auth, middleware or the role
matrix.

## Roles

`CUSTOMER` · `B2B_BUYER` · `VENDOR` · `AFFILIATE` · `ADMIN`

A user holds an **array** of roles, so one account can be both a customer and an
affiliate. There is a single seller role — `VENDOR` — that serves retail and business
buyers alike; B2C vs B2B is a property of a listing, not of the account. Sponsored ads
are a capability vendors buy and admins moderate, not a separate account type.

`ADMIN` cannot be self-assigned at signup. Create the first one with:

```bash
cd server
npm run create-admin -- --email you@example.com --password 'Str0ngPassword' --name "Your Name"
```

## Scripts

**server/**

| Command | Does |
|---|---|
| `npm run dev` | Start with nodemon |
| `npm start` | Start for production |
| `npm test` | Run the suite once against an in-memory replica set |
| `npm run test:watch` | Same, re-running on change |
| `npm run test:coverage` | Same, with a coverage report |
| `npm run migrate` | Apply pending migrations — indexes and constraints |
| `npm run migrate:status` | List applied and pending migrations, change nothing |
| `npm run smoke` | End-to-end auth + RBAC check |
| `npm run create-admin` | Create or promote an admin |

Run `npm run migrate` as a release step, after deploy and before the instance takes
traffic. Production sets `autoIndex: false` — building indexes implicitly on boot is how a
deploy stalls behind a foreground index build — so in production an index exists only if a
migration created it.

**client/**

| Command | Does |
|---|---|
| `npm run dev` | Vite dev server on :5173 with `/api` proxy |
| `npm run build` | Production build to `dist/` |
| `npm run preview` | Serve the built bundle |
| `npx oxlint src` | Lint |

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — folder layout and the reasoning behind it
- [Module ownership](docs/MODULE_OWNERSHIP.md) — who owns which file, the two-sided domain
  table, and the shared files neither engineer changes alone. **Authoritative.**
- [productService contract](docs/PRODUCT_SERVICE_CONTRACT.md) — the only sanctioned way to
  reach product data, and the frozen DTO the demand side codes against
- [Getting started](docs/GETTING_STARTED.md) — setup, environment variables, troubleshooting
- [API conventions](docs/API_CONVENTIONS.md) — response envelope, errors, adding a module
- [RBAC](docs/RBAC.md) — roles, permissions, guarding routes
- [Deployment](docs/DEPLOYMENT.md) — Vercel and Render
- [Hardening](docs/HARDENING.md) — production configuration, bounded reads, query
  plans, rate limiting, caching, and what an operator must configure
- [Release readiness](docs/RELEASE_READINESS.md) — cross-domain audit, the smoke
  sequence, scheduled-work requirements and the deploy checklist

## Status

**Foundation.** Project structure · Mongo connection · env validation · API structure · JWT
auth with refresh rotation · RBAC · error handling · response envelope · security middleware ·
Cloudinary foundation · frontend routing and guards · shared UI components · docs.

**Phase 0 — complete and approved.** The infrastructure both engineers build on, written
once so that two parallel lanes cannot each grow their own version of it: the test harness
(in-memory replica set), the migration runner and its ledger, the money convention (every
monetary value is an integer number of minor units — a float price compounds rounding error
through commission into settlement, and a wrong payout cannot be corrected retroactively),
the append-only audit log, the seller context and ownership middleware that is the single
mitigation for one seller reading another seller's data, the extended permission matrix, and
the frozen `Product` and `SellerProfile` schemas.

**Phase 1 — complete and approved.** The `productService` contract: one product document
carrying embedded B2C and B2B configurations — there is no separate B2C product and B2B
product — with every cross-module read returning a deep-frozen `ProductDTO`, so a consumer
writing to product data is structurally impossible rather than merely discouraged. Locked by
78 contract specs. The mutations are declared but deliberately unimplemented: each throws
`ContractNotImplementedError` until its owner builds it.

**Next: business modules** (customer, B2B, vendor, affiliate, sponsored ads, admin). Only the
`auth/` and `users/` modules exist today. Work is split by **market side** — Person 1 takes
demand (storefront, cart, checkout, retail orders, RFQ creation, quote comparison, buyer
negotiation, B2B checkout, buyer chat), Person 2 takes supply and platform (vendor catalog,
inventory, pricing, fulfilment, quotations, affiliate, sponsored ads, all admin). B2B is
divided down the middle rather than handed to one person, so read
[MODULE_OWNERSHIP.md](docs/MODULE_OWNERSHIP.md) before starting a module: for every two-sided
domain the owner of the CREATE action owns the model and the core service, and the other
engineer adds only their own endpoints, controllers and UI on top. That rule is what keeps a
`BuyerRFQ` and a `VendorRFQ` from ever existing.

Verified baseline: **186/186 tests · 22/22 Atlas auth/RBAC smoke · server lint clean · client
lint clean · client build clean.**
