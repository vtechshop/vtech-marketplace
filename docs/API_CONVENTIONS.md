# API conventions

Base URL: `/api/v1`. Versioning by URL prefix means a v2 can be introduced beside v1
without breaking deployed clients — add `routes/v2/index.js` and mount both.

## Response envelope

Every response, success or failure, has the same top-level shape. The frontend
discriminates on `success`.

**Success**

```json
{
  "success": true,
  "message": "Users fetched",
  "data": { },
  "meta": { }
}
```

**Paginated** — `meta.pagination` is identical on every list endpoint, so one pagination
component works everywhere.

```json
{
  "success": true,
  "message": "Users fetched",
  "data": [],
  "meta": {
    "pagination": {
      "page": 1, "limit": 20, "total": 137, "totalPages": 7,
      "hasNextPage": true, "hasPrevPage": false
    }
  }
}
```

**Failure**

```json
{
  "success": false,
  "message": "Request validation failed",
  "code": "VALIDATION_ERROR",
  "errors": [{ "field": "body.email", "message": "Enter a valid email address" }],
  "requestId": "0f1c…"
}
```

Never branch on `message` — it is human-readable copy and will be reworded. Branch on
`code`.

## Error codes

| Code | Status | Meaning |
|---|---|---|
| `VALIDATION_ERROR` | 400 / 422 | Malformed or invalid input |
| `UNAUTHENTICATED` | 401 | No or unusable credentials |
| `INVALID_CREDENTIALS` | 401 | Wrong email or password |
| `TOKEN_EXPIRED` | 401 | Access or refresh token expired |
| `TOKEN_INVALID` | 401 | Token malformed or unknown |
| `FORBIDDEN` | 403 | Authenticated but not permitted |
| `NOT_FOUND` | 404 | No such resource or route |
| `CONFLICT` | 409 | Unique constraint violated |
| `RATE_LIMITED` | 429 | Too many requests |
| `PAYLOAD_TOO_LARGE` | 400 | Body or upload over the limit |
| `UPLOAD_FAILED` | 502 / 503 | Cloudinary unavailable or rejected the file |
| `SERVICE_UNAVAILABLE` | 503 | Database down |
| `INTERNAL_ERROR` | 500 | Unexpected — details go to the logs, not the client |

`requestId` appears on every error and in `X-Request-Id` on every response. It is the
fastest way to tie a user's bug report to the server-side trace.

## Endpoints

| Method | Path | Access |
|---|---|---|
| `GET` | `/health` | Public (unversioned — Render's health probe) |
| `GET` | `/api/v1/health` | Public |
| `POST` | `/api/v1/auth/register` | Public |
| `POST` | `/api/v1/auth/login` | Public |
| `POST` | `/api/v1/auth/refresh` | Refresh cookie |
| `POST` | `/api/v1/auth/logout` | Refresh cookie |
| `GET` | `/api/v1/auth/me` | Authenticated |
| `POST` | `/api/v1/auth/logout-all` | Authenticated |
| `PATCH` | `/api/v1/auth/change-password` | Authenticated |
| `GET` | `/api/v1/users/me` | `profile:read` |
| `PATCH` | `/api/v1/users/me` | `profile:update` |
| `GET` | `/api/v1/users` | `user:read:any` |
| `GET` | `/api/v1/users/:userId` | Self, or `user:read:any` |

## Adding a module

Say you are building the customer address book — a single-audience module, with
no core service anywhere else in the tree. (For a domain that already has one,
read the callout after step 7 first: the recipe changes.)

**1. Create the slice.**

```
server/src/modules/customer/addresses/
├── address.routes.js
├── address.controller.js
├── address.service.js
└── address.validation.js
```

**2. Validation** — Zod schemas, one per operation.

```js
export const createAddressSchema = z.object({
  label: z.string().trim().min(2).max(60),
  line1: z.string().trim().min(3).max(200),
  postalCode: z.string().trim().min(3).max(16),
});
```

**3. Service** — the logic. No `req`, no `res`, so it stays testable.

```js
export async function createAddress(userId, data) {
  // The model is the fifth file in the slice when the module owns one:
  //   server/src/modules/customer/addresses/address.model.js
  return Address.create({ ...data, user: userId });
}
```

A module's own service may hold its own documents, because nothing outside the
module sees them. Step 4 decides what actually leaves the process.

**4. Controller** — thin, wrapped in `asyncHandler`, reading `req.validated`.

```js
export const create = asyncHandler(async (req, res) => {
  const address = await addressService.createAddress(req.auth.userId, req.validated.body);
  return sendCreated(res, {
    data: { address: address.toPublicJSON() },
    message: 'Address created',
  });
});
```

The projection is not decoration. `toPublicJSON()` — declared on the schema the
way `User` declares it — is what keeps the response shape a deliberate decision,
so a field added to the model next month is not published to every client the
moment it is added. `sendCreated` never receives the Mongoose document itself.

**5. Routes** — `authenticate` → `authorize` → `validate` → handler, in that order.

```js
router.post(
  '/',
  authenticate,
  authorize(PERMISSIONS.PROFILE_UPDATE),
  validate({ body: createAddressSchema }),
  addressController.create,
);
```

Guard with a capability that already exists in `constants/permissions.js` — an
address book is part of the caller's own account, so `PROFILE_UPDATE` covers it.
A domain that genuinely needs a new capability **appends** one there, never
reorders or renames.

**6. Mount it** in `server/src/routes/v1/index.js`:

```js
router.use('/addresses', addressRoutes);
```

**7. Frontend** — add the paths to `client/src/api/endpoints.js`, then call them through
`api` from `@/api/client`.

Illustrative — no addresses module exists yet; `routes/v1/index.js` still mounts
only `auth` and `users`.

**When the domain already has a core service, step 3 is the step you skip.** If
`server/src/services/` already holds one, the module does **not** define a
second service and never touches the collection itself. Its controller calls the
existing core service; steps 1, 2, 4, 5, 6 and 7 are unchanged.

`products` is the live case. `server/src/services/product.service.js` is the one
sanctioned way to reach product data, and `server/src/models/Product.js` is
frozen, so a demand-side catalog controller reads through it:

```js
const product = await productService.getForBuyer(req.validated.params.productId, {
  channel: 'B2C',
});
return sendSuccess(res, { data: { product }, message: 'Product fetched' });
```

What comes back is already the deep-frozen DTO, so there is nothing left to
project. A `modules/products/product.service.js` calling `Product.create(...)`
would be two faults at once: a second core service for a domain that already has
one, and a write straight across an ownership boundary. Vendor and admin product
writes are `productService` mutations, owned by the engineer who owns the
catalog. [MODULE_OWNERSHIP.md](./MODULE_OWNERSHIP.md) rules out both.

## Two-sided modules

A handful of domains — RFQ, quotation, negotiation, B2B conversation, orders and
B2B disputes — have a buyer half and a vendor/admin half. They still get **one model and one
core service**; only the HTTP surface is split. Who owns which one is settled in
[MODULE_OWNERSHIP.md](./MODULE_OWNERSHIP.md) and is not restated here. The short
form: whoever owns the CREATE action authors the model and the core service, and
the other engineer adds only their own routes, controller, validation and UI on
top of it.

The recipe above still applies, with four amendments.

**1. The core service lives outside both module directories.**

```
server/src/services/rfq.service.js      ← the one core service
server/src/modules/b2b-buyer/rfq/       ← buyer routes + controller
server/src/modules/vendor/rfq-inbox/    ← vendor routes + controller
```

A single-audience module keeps its service beside its controller
(`modules/<name>/<name>.service.js`). A two-sided one cannot: two module trees
call it, and whichever folder it sits in becomes a directory the other engineer
has to reach into. Promoting it to `src/services/` makes it legible as a shared
contract rather than one module's internals — and a shared contract gets a
contract test locking its public surface before the second side builds against
it, the way `product.service.js` does.

**2. One module directory per audience, one `/api/v1` prefix.** Audience belongs
in the path, not in a query flag or a header. Most domains have two audiences;
one with admin oversight has three:

```
POST  /api/v1/b2b/rfqs        buyer creates       → modules/b2b-buyer/rfq/
GET   /api/v1/vendors/rfqs    vendor receives     → modules/vendor/rfq-inbox/
GET   /api/v1/admin/rfqs      platform oversight  → modules/admin/rfq-oversight/
```

Illustrative — none of these exist yet; `routes/v1/index.js` still mounts only
`auth` and `users`.

The alternative, one router that branches on the caller's role, reads as shorter
and costs more: both engineers then edit the same file for every change, and the
route table stops telling a reader who may call what. Separate mounts keep each
half in its owner's tree and keep `routes/v1/index.js` append-only, so the
routine conflict there resolves by keeping both lines rather than choosing one.

**3. Every route carries its own permission**, never one permission for the whole
domain. The buyer half of RFQ is guarded by `B2B_QUOTE_REQUEST`, the vendor half
by `B2B_RFQ_READ` and `B2B_RFQ_RESPOND`, admin oversight by the admin
permissions. This is where "guard with a permission, not a role" earns its keep:
a seller team member holds a subset of the account owner's permissions, so
`role === 'vendor'` answers a different question than *may this caller respond to
an RFQ*. New capabilities are **appended** to `constants/permissions.js` — never
reordered or renamed.

**4. State transitions are core-service functions.** A controller sets no status
field, on either side. `accept`, `reject`, `withdraw`, `cancel`, `ship` live in
the core service and both audiences call the same one. The transition is where
the invariants sit — which prior states are legal, who may make the move, what
audit entry is written, what must happen inside one transaction — and two
controllers reimplementing the same transition drift apart quietly instead of
failing loudly. The non-owning side never writes to the collection at all.

Reads across the boundary return DTOs, never Mongoose documents. Product goes a
step further: `toContractShape()` deep-freezes what it hands back, so an
accidental write on the consuming side is structurally impossible rather than
merely discouraged.

## Rules

- Controllers stay thin. Logic lives in services.
- Read input from `req.validated`, never from `req.body` directly — that is what
  guarantees defaults were applied and unknown keys stripped. (`req.query` is a read-only
  getter in Express 5, so it cannot be overwritten in place anyway.)
- Throw `ApiError`; never `res.status(500).json(...)` inside a controller.
- Wrap every async handler in `asyncHandler`.
- Guard with a permission, not a role.
- Every list endpoint paginates via `sendPaginated`.
- Never return a raw Mongoose document — use `toPublicJSON()` or an equivalent, so a
  field added to the schema is not silently exposed.
