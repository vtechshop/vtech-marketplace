# Roles and access control

## Roles

| Role | Who it is |
|---|---|
| `CUSTOMER` | Retail buyer (B2C) |
| `B2B_BUYER` | Business buyer — wholesale terms, quote requests |
| `VENDOR` | Seller. **One seller role**, serving both retail and business buyers |
| `AFFILIATE` | Promotes listings for commission |
| `ADMIN` | Operates and moderates the platform |

Three decisions worth stating explicitly, because they shape everything downstream:

**A user holds an array of roles.** `roles: ['CUSTOMER', 'AFFILIATE']` is a normal
account. Someone who buys and also promotes does not need two logins, and their order
history does not fragment across accounts.

**There is no separate B2C seller and B2B seller.** Whether an offer is retail or
wholesale is a property of the *listing*, not the account. A vendor who adds a wholesale
tier does not get a second account, a second dashboard or a second review score.

**Sponsor is not a role.** Sponsored ads are something a vendor buys
(`sponsorship:manage`) and an admin moderates (`sponsorship:moderate`). Modelling it as
an account type would mean every vendor running an ad needed a second login.

`ADMIN` is absent from `SELF_ASSIGNABLE_ROLES`, so it is rejected by the registration
schema. The only way to create one is `npm run create-admin`, which needs shell access to
the environment.

## One account type

`roles` stays an array, but every account has exactly **one account type** — the label
every client shows. It is the role highest in this order that the account holds
(`ACCOUNT_TYPE_PRECEDENCE`, `accountTypeOf()` in `server/src/constants/roles.js`):

`ADMIN` > `VENDOR` > `AFFILIATE` > `B2B_BUYER` > `CUSTOMER`

**Shopping is not an account type.** Customer shopping is a capability of every account
and does not depend on a `CUSTOMER` role entry: `VENDOR` holds `order:read:own` and
`payment:initiate` (it already had `payment:read:own`), and `AFFILIATE` holds all three.
They read and pay for their *own* orders only. No B2B buyer permission comes with them —
buying wholesale still needs `B2B_BUYER` and its approved application.

**`VENDOR` and `AFFILIATE` are never held together** (`hasRoleConflict()`). The server
refuses every road to that pair:

| Path | Refusal |
|---|---|
| `POST /vendor/register` by an account holding `AFFILIATE`, or with an affiliate profile `PENDING`/`ACTIVE`/`SUSPENDED` (`REJECTED`/`CLOSED` do not block) | 409 "This is an affiliate account. An affiliate account can't also register as a seller." — checked before anything is written; the `$addToSet VENDOR` filter also carries `roles: { $ne: AFFILIATE }` and a no-match aborts the transaction, so no `SellerProfile` is left behind |
| Affiliate approval / reinstatement (`POST /admin/affiliates/:id/review` `ACTIVATE`) on an account holding `VENDOR` or owning an `APPROVED` shop | 409 "This is a seller account. A seller account can't also become an affiliate." — `syncRole`'s `$addToSet AFFILIATE` filter carries `roles: { $ne: VENDOR }`; activation treats a no-match as the same 409 and rolls back |
| Seller verification approval, and seller reinstatement, when the owner holds `AFFILIATE` | 409 (affiliate message) |
| `PATCH /admin/users/:userId/roles` with both | 422, `errors[0].field = body.roles`, pointing at "Resolve account type" |

Suspending, rejecting and closing an affiliate still work on a legacy account that holds
both (the `$ne` filter only stops the role being *added*).

**Until it is resolved, a legacy account cannot use the affiliate workspace.**
`refuseRoleConflict` (middleware/accountType.js) sits on every `/affiliate` workspace route:
`PATCH /me`, the dashboard, referrals, commissions, and every `/payouts` route (balance,
destination, request, history, detail). It answers 403 with the same words the apps show
("This account is both a seller and an affiliate. An administrator will review it and keep
one…") and `errors[0] = { field: 'accountType', message: 'ROLE_CONFLICT' }`.

- **Still open to the account:** `POST /attribute` (shopping), `GET /me` (the apps read the
  status from it) and the notification inbox.
- **Untouched:** commissions, referrals and balances. Its Vendor workspace works as before.
- **Ends by itself** once an administrator keeps one role, because roles are re-read on
  every request.
- **Getting unpaid commission paid:** keep VENDOR is refused while commission is unpaid (see
  below). Either an administrator pays it on the affiliate's behalf (`POST /admin/payouts`,
  which needs a payout destination already on file), or the administrator keeps AFFILIATE
  and the affiliate requests the payout as normal.

`tests/contract/routeGuards.contract.test.js` fails if a new affiliate workspace route is
added without the guard.

### Clients

`toPublicJSON()` (register, login, refresh, `/auth/me`, `/users/me`) and the admin user DTO
carry `accountType` (string) and `roleConflict` (boolean) beside `roles`.
`GET /admin/users?roleConflict=true` lists only accounts holding both.

### Resolving a legacy account

`POST /admin/users/:userId/account-type` — `ROLE_MANAGE`, not on your own account (400).
Body `{ keep: "VENDOR" | "AFFILIATE", reason: string (trimmed, 5–500) }`. Responds 200 with
`{ user }` in the same shape as the roles endpoint.

| Status | When |
|---|---|
| 404 | no such user |
| 409 "This account does not hold both Vendor and Affiliate" | nothing to resolve |
| 409 | keep `VENDOR` while the affiliate has commission `PENDING`/`APPROVED`/`PAYABLE` or a payout in flight |
| 409 | keep `AFFILIATE` while the shop has open orders (retail or wholesale, not yet delivered/cancelled/returned/refunded) or active replacement requests — the message gives the counts |
| 409 | keep `AFFILIATE` while the shop has settlement entries not yet `PAID` or a payout in flight |
| 422 | bad body |

- **keep VENDOR**: the affiliate profile is `CLOSED` through `affiliateService.close`, then
  `AFFILIATE` is pulled.
- **keep AFFILIATE**: an `APPROVED` shop is `SUSPENDED` through `sellerService.setSuspension`
  (other statuses are left as they are; none of them is on sale), then `VENDOR` is pulled.

Why the money refusals: a `CLOSED` affiliate can never be paid out (`assertPayable` requires
`ACTIVE`), and a `SUSPENDED` seller's payouts are paused — and the account would lose the role
it collects them with. Rather than change payout rules, the action waits until the money is
paid. Nothing is deleted or reversed; `tokenVersion` is bumped, refresh sessions are revoked,
and `USER_ROLES_CHANGED` is audited with before/after roles plus `keep` and `reason`.

## Permissions

Routes are guarded by **permission**, never by a role name:

```js
// server/src/modules/vendor/vendor.routes.js
router.post(
  '/products',
  authenticate,
  authorize(PERMISSIONS.CATALOG_MANAGE),
  validate({ body: createProductSchema }),
  vendorController.createProduct,
);
```

Roles map to permissions in exactly one place —
`server/src/constants/permissions.js`. When a capability moves between roles, or a new
role appears, you edit that matrix and nothing else. With role checks spread across
controllers, the same change is a repo-wide grep that is easy to get half-right, and the
half you miss is a security hole.

### Current matrix

The catalogue holds **50 permissions**. Every authenticated user holds `profile:read`,
`profile:update`, `catalog:read`; the table lists what each role adds on top of those
three.

| Role | Holds | Additionally holds |
|---|---|---|
| `CUSTOMER` | 4 | `order:read:own` |
| `B2B_BUYER` | 9 | `order:read:own`, `b2b:quote:request`, `b2b:order:place`, `chat:read`, `chat:send`, `chat:attachment:upload` |
| `VENDOR` | 32 | `media:upload`; the five `seller:*` account permissions; `catalog:manage`, `inventory:read`, `inventory:manage`; `order:manage`, `return:manage`, `shipment:manage`; the seven wholesale `b2b:*` seller permissions; `chat:read`, `chat:send`, `chat:attachment:upload`; the four read-only money permissions; `lead:manage`, `analytics:read:own`, `sponsorship:manage` |
| `AFFILIATE` | 4 | `affiliate:dashboard:read` |
| `ADMIN` | 50 | Every permission, resolved dynamically |

The `VENDOR` cell is grouped for reading; `permissions.js` enumerates it and is the source
of truth, so count from the file rather than from this page. It is by far the largest set
because one seller account covers retail and wholesale, catalog and fulfilment — the
single-seller-role decision above is what makes it 32 rather than two roles of about
twenty each.

Worth reading out of that row is what `VENDOR` does *not* hold. The four money
permissions it carries are reads; `commission:manage` and `payout:manage` are admin-only,
because those figures are computed server-side and a seller must never be in a position to
restate them. `chat:moderate` and `sponsorship:moderate` are likewise admin-only: a vendor
buys an ad and answers a conversation, but does not police either.

`ADMIN` is computed from the full permission list rather than enumerated, so a newly
added permission is never accidentally withheld from administrators.

## The matrix is shared, and append only

`server/src/constants/permissions.js` is one of the shared files listed in
[MODULE_OWNERSHIP.md](./MODULE_OWNERSHIP.md) — **both** engineers add to it and neither
owns it. Person 1 appends the demand-side permissions their storefront, checkout and buyer
B2B screens need; Person 2 appends the supply-side and admin ones. There is no second
matrix, no per-module permission file and no buyer-only constant living inside Person 1's
module: `authorize()` resolves against this one object, and a permission it cannot see
does not exist.

**Append only. Never reorder, never rename.** Append here means *add lines without
touching existing ones* — the end of the domain group you are working in is fine, moving
an entry that is already there is not. A rename is a silent authorisation change: the
string in `PERMISSIONS` is simultaneously what `ROLE_PERMISSIONS` grants, what a route
hands to `authorize()` and what the client mirrors, so renaming it in one place leaves
every route compiling while it quietly denies — or, if a role list still carries the old
string, quietly allows. Reordering costs nothing at runtime but turns the next merge into
a manual reconstruction.

Expect this file to conflict on most merges. That is the ordinary consequence of two
people appending to one list, not a sign anything went wrong, and the resolution is always
the same: **keep both sides.** Never resolve a conflict here by dropping the other
engineer's entries. A lost `PERMISSIONS` entry breaks every route that names it and fails
loudly; a lost `ROLE_PERMISSIONS` line is quieter and worse — the route still exists, the
role simply stops getting through it, and `ADMIN` silently narrows too, since it is
derived from the same list.

## Two-sided domains guard each side separately

[MODULE_OWNERSHIP.md](./MODULE_OWNERSHIP.md) gives each two-sided domain — RFQ, quotation,
negotiation, B2B conversation, orders — exactly one model and one core service, owned by
whoever creates the record. That is a decision about *storage*. It says nothing about
access, and the two must not be collapsed into each other:

> **One model does not mean one permission.** The buyer-side and vendor-side endpoints of
> a two-sided domain are guarded by **different** permissions, even though they read and
> write the same collection.

The reason is that owning the model does not make you the owner of both audiences. Person
1 owns the RFQ model, but the endpoints that let a vendor read and answer an RFQ are
Person 2's, and a buyer must never reach them. Were both halves guarded by one shared
permission, granting it to `B2B_BUYER` would hand buyers the vendor verbs as well, and the
only thing left between a buyer and a vendor's inbox would be a controller remembering to
check. Permissions are the boundary precisely so that no controller has to remember.

The catalogue already carries the split:

| Domain | Model + core service | Buyer-side guard | Vendor-side guard |
|---|---|---|---|
| RFQ | P1 | `b2b:quote:request` | `b2b:rfq:read` · `b2b:rfq:respond` |
| Quotation | P2 | *not in the catalogue yet* | `b2b:quote:manage` |
| Negotiation | P2 | *not in the catalogue yet* | `b2b:negotiation:manage` |
| B2B order | P1 | `b2b:order:place` | `b2b:order:manage` |
| Retail order | P1 | `order:read:own` | `order:manage` |
| B2B conversation | P1 | `chat:read` · `chat:send` | `chat:read` · `chat:send` |

**The gaps are unbuilt work, not oversights.** A buyer viewing, comparing, accepting or
rejecting a quotation, or countering inside a negotiation, has no permission today.
Person 1 appends one when those screens are built. What they must not do is grant
`b2b:quote:manage` to `B2B_BUYER` to save the line: that permission also carries create,
submit, revise and withdraw, so the shortcut would let a buyer issue the quotation they
are supposed to be evaluating.

**Conversation is the exception that shows where the rule stops.** Reading and sending are
the same act on both sides, so both roles hold the same two permissions and the separation
moves down a level — the core service scopes every query to the conversation's
participants, the way `middleware/sellerContext.js` scopes seller routes. A permission
answers *may this kind of user do this kind of thing*; it never answers *is this their
record*. Where a verb genuinely differs by side it gets its own permission, which is why
`chat:moderate` exists as a separate entry, and why `VENDOR` does not hold it: moderation
is an admin capability, and admin belongs to Person 2.

## Backend guards

All of these run **after** `authenticate`.

| Guard | Requires |
|---|---|
| `authorize(...perms)` | **All** of the given permissions |
| `authorizeAny(...perms)` | **At least one** of them |
| `requireRole(...roles)` | At least one of the roles |
| `requireAdmin` | The `ADMIN` role |
| `requireSelfOr(perm, param)` | The route param matches the caller, **or** they hold `perm` |

`requireSelfOr` covers most "can they touch this record?" questions:

```js
// Your own profile, or anyone's if you can read any user
router.get('/:userId', requireSelfOr(PERMISSIONS.USER_READ_ANY), getUserById);
```

A denial returns `403` with code `FORBIDDEN` and names the missing permission in
`errors[]`, which makes debugging a misconfigured route immediate.

## Frontend guards

```jsx
// client/src/app/router.jsx
{
  element: <RoleRoute permissions={[PERMISSIONS.CATALOG_MANAGE]} />,
  children: [{ path: 'vendor/products', element: withSuspense(VendorProducts) }],
}
```

| Guard | Purpose |
|---|---|
| `<ProtectedRoute />` | Needs a session; redirects to `/login`, remembering the target |
| `<GuestRoute />` | Signed-out only (`/login`, `/register`) |
| `<RoleRoute roles / permissions />` | Needs specific access; redirects to `/forbidden` |

Inside components, use the `useAuth()` helpers to decide what to render:

```jsx
const { hasPermission, hasRole } = useAuth();
{hasPermission(PERMISSIONS.CATALOG_MANAGE) && <AddProductButton />}
```

> **The frontend never enforces anything.** It decides what to *render*. Anyone can edit
> the JavaScript running in their own browser. The server re-authorises every request
> independently, and that check is the only one that counts. Treat the frontend guards as
> a courtesy to the user, not as security.

## Adding a role

1. Add it to `ROLES` in `server/src/constants/roles.js`.
2. Give it an entry in `ROLE_PERMISSIONS` in `server/src/constants/permissions.js`.
3. Decide whether it belongs in `SELF_ASSIGNABLE_ROLES`.
4. Mirror steps 1–3 in `client/src/constants/roles.js`, and add a label and description.
5. Run `cd server && npm run smoke`.

No route or controller should need to change. If one does, that route is checking a role
where it should be checking a permission.

## Adding a permission

1. Add it to `PERMISSIONS` in `server/src/constants/permissions.js`, at the end of the
   domain group it belongs to or in a new group. Do not move an existing entry.
2. Grant it to the roles that should hold it in `ROLE_PERMISSIONS`. `ADMIN` picks it up
   automatically.
3. Mirror it in `client/src/constants/roles.js` if the UI renders against it. That file
   carries only the subset the frontend needs — 17 of the 50 today — not the whole
   catalogue.
4. Guard the route with `authorize(PERMISSIONS.YOUR_NEW_PERMISSION)`.
5. In a two-sided domain, guard **your** audience's endpoints and only those. If the other
   side needs to touch the same record, they append their own permission rather than
   borrowing yours.
