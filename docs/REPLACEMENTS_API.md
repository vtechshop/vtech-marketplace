# Retail replacement requests (7-day replacement window) — API

Server contract for the website and the mobile app. Everything below is
implemented in `server/` and covered by
`server/tests/integration/replacementRequests.api.test.js` and
`server/tests/unit/replacementWindow.test.js`.

- Service: `server/src/services/replacement.service.js`
- Model: `server/src/models/ReplacementRequest.js` (collection `replacementrequests`)
- Window rule: `server/src/domain/replacementWindow.js`
- Routes: `server/src/modules/replacements/` and `server/src/modules/customer/orders/orders.routes.js`
- Index migration (must run before production use): `server/migrations/032-replacement-request-indexes.js`

## 1. What it is

A retail (B2C) customer can ask the **seller** to replace one delivered order
line within 7 calendar days of delivery. The seller reviews it and moves it
through to completion. An administrator can do anything the seller can, and
can also override a decision.

- **Retail orders only.** Wholesale (B2B) orders keep using disputes.
- **Any line of a retail order** may be requested. No product flag is needed.
- **One request per order line, ever.** After a request exists (whatever its
  status, including REJECTED or COMPLETED) that line cannot be requested again.
- **Nothing moves money and the order status never changes.** Refund, cancel
  and dispute flows are separate. The only side effect is that the seller's
  held earnings for that order are not released while a request is active
  (section 9).
- The server decides everything: eligibility, the window, the responsible
  seller, the allowed status changes. Dates or statuses sent by a client are
  ignored.

## 2. Conventions

All paths are under `/api/v1`. All requests need `Authorization: Bearer <accessToken>`.

Success envelope:

```json
{ "success": true, "message": "…", "data": { … } }
```

Paged lists put the array straight in `data` and the paging in `meta`:

```json
{
  "success": true,
  "message": "Replacement requests fetched",
  "data": [ { /* Replacement */ } ],
  "meta": {
    "pagination": {
      "page": 1, "limit": 20, "total": 1, "totalPages": 1,
      "hasNextPage": false, "hasPrevPage": false
    }
  }
}
```

Error envelope (switch on `code`, never on `message`):

```json
{
  "success": false,
  "message": "Human-readable sentence",
  "code": "VALIDATION_ERROR",
  "errors": [ { "field": "body.quantity", "message": "…", "code": "custom" } ],
  "requestId": "…"
}
```

Validation errors are **422** with `code: "VALIDATION_ERROR"` and one entry per
problem in `errors`, `field` being `body.<name>`, `query.<name>` or
`params.<name>`. Show `errors[i].message` next to the matching form field.

Dates are ISO-8601 strings in UTC (e.g. `"2026-12-08T18:29:59.999Z"`).

## 3. Eligibility and the 7-day window

### The window rule (exact)

Calendar days are counted in **India Standard Time (Asia/Kolkata, UTC+05:30)**.

```
D             = the IST calendar date of order.fulfillment.deliveredAt
windowEndsAt  = 23:59:59.999 IST on D + 7   (= 00:00 IST on D + 8, minus 1 ms)
open          ⇔ server_now <= windowEndsAt
```

Example: delivered 1 Dec 2026 at 18:30 IST → day 0 is 1 Dec, day 7 is 8 Dec →
requests accepted until **8 Dec 23:59:59.999 IST**, refused from **9 Dec 00:00 IST**.
A delivery at 00:10 IST on 2 Dec counts as 2 Dec (IST), even though it is 1 Dec in UTC.

`deliveredAt` is the order's own `fulfillment.deliveredAt` (set only when
delivery is confirmed). An order with no `deliveredAt` has no window and is not
eligible. `now` is the server clock. Use the server's `windowEndsAt` to display
the deadline; do not compute it on the device.

### Order-level conditions (checked in this order)

| `notAllowedReason`   | When |
|----------------------|------|
| `NOT_RETAIL`         | The order is wholesale (`channel: "B2B"`). |
| `NOT_DELIVERED`      | Order is `CANCELLED`; or not yet delivered; or has no `deliveredAt`. |
| `DISPUTE_OPEN`       | Order is `DISPUTED` or has a dispute attached. |
| `ORDER_NOT_ELIGIBLE` | Delivered but now `REFUND_REQUESTED`, `RETURNED` or `REFUNDED`. |
| `WINDOW_EXPIRED`     | `now > windowEndsAt`. |
| `ALREADY_REQUESTED`  | (Line-level) this line already has a request. |

Eligible order statuses: `DELIVERED`, `BUYER_CONFIRMED`, `COMPLETED`.

Line-level conditions: the line must belong to the order; `quantity` is an
integer from 1 to the line's ordered quantity.

## 4. Customer order detail — the `replacement` block

`GET /customer/orders/:orderId` (existing endpoint) now also returns
`data.replacement` alongside `order`, `canCancel`, `paymentRecovery` and
`canConfirmDelivery`. It is **`null` for a wholesale (B2B) order**. For a retail
order:

```json
{
  "replacement": {
    "windowEndsAt": "2026-12-08T18:29:59.999Z",
    "expired": false,
    "eligibleNow": true,
    "notAllowedReason": null,
    "photoUpload": { "available": false, "maxPhotos": 5 },
    "items": [
      {
        "itemId": "665f…a1",
        "canRequest": true,
        "requestId": null,
        "status": null,
        "notAllowedReason": null
      },
      {
        "itemId": "665f…a2",
        "canRequest": false,
        "requestId": "6660…b7",
        "status": "UNDER_REVIEW",
        "notAllowedReason": "ALREADY_REQUESTED"
      }
    ]
  }
}
```

| Field | Meaning |
|-------|---------|
| `windowEndsAt` | Last instant a request is accepted, or `null` when the order has no delivery time. |
| `expired` | `true` only when there is a window and it has closed. (`false` when there is no window at all.) |
| `eligibleNow` | Order-level: a new request could be made right now. |
| `notAllowedReason` | Order-level reason (table in section 3), or `null`. |
| `photoUpload.available` | Whether `POST /customer/replacements/evidence` will work on this deployment. When `false`, hide/disable the photo picker and say "Photo upload is not available yet" — the request can still be sent without photos. |
| `photoUpload.maxPhotos` | `5`. |
| `items[]` | One entry per order line (`itemId` = `order.items[].id`). |
| `items[].canRequest` | Show "Request replacement" for this line only when `true`. |
| `items[].requestId` / `status` | The existing request for this line, if any (link to it). |
| `items[].notAllowedReason` | `ALREADY_REQUESTED` when a request exists; otherwise the order-level reason; `null` when allowed. |

## 5. The Replacement object

Every endpoint returns requests in this shape:

```json
{
  "id": "6660…b7",
  "requestNumber": "RPL-261219-1A2B3C4D",
  "orderId": "665f…90",
  "orderNumber": "ORD-…",
  "itemId": "665f…a1",
  "product": { "id": "665e…11", "name": "Glass jar 1L", "sku": "JAR-1L", "image": "https://…" },
  "quantity": 1,
  "reason": "DAMAGED",
  "description": "The glass jar arrived cracked and leaking.",
  "evidence": [ { "publicId": "marketplace/orders/replacements/<userId>/abc", "url": null } ],
  "status": "REQUESTED",
  "isActive": true,
  "rejectionReason": null,
  "deliveredAt": "2026-12-01T13:00:00.000Z",
  "windowEndsAt": "2026-12-08T18:29:59.999Z",
  "history": [
    { "status": "REQUESTED", "at": "2026-12-02T05:00:00.000Z", "byType": "CUSTOMER", "note": null, "reason": null }
  ],
  "allowedTransitions": [],
  "closedAt": null,
  "createdAt": "2026-12-02T05:00:00.000Z",
  "updatedAt": "2026-12-02T05:00:00.000Z"
}
```

| Field | Notes |
|-------|-------|
| `requestNumber` | `RPL-YYMMDD-XXXXXXXX`; safe to show and quote to support. |
| `product` | Snapshot of the order line at sale time (`image` is the product image URL or `null`). |
| `reason` | `DAMAGED`, `DEFECTIVE` (defective / not working), `WRONG_ITEM`, `MISSING_PARTS` (missing parts or accessories), `OTHER`. |
| `evidence[].url` | A **short-lived (5 min) signed URL**, present only on the single-request detail endpoints (`GET …/replacements/:id`) — `null` in lists, in create/status responses, and whenever storage is off or signing fails. Re-fetch the detail to get fresh URLs. |
| `status` | See section 7. |
| `isActive` | `false` once `REJECTED` or `COMPLETED`. |
| `rejectionReason` | Reason of the most recent rejection; cleared (`null`) if an admin reopens the request. |
| `history[]` | Every change, oldest first. `byType` is `CUSTOMER`, `SELLER` or `ADMIN`. `note` is the optional message to the other party (e.g. how to hand the product back); `reason` is set on moves to `REJECTED`. |
| `allowedTransitions` | The statuses **the caller** may move it to now. Always `[]` for customers. Render action buttons from this list. |
| `closedAt` | Set when it reaches `REJECTED`/`COMPLETED`; `null` again if reopened. |

Extra fields in the **admin** view only: `buyerId`, `sellerId`, and
`history[].by` (the user id who made each change). The seller view carries no
customer contact details — the seller opens the order itself
(`/vendor/b2b/orders/<orderId>`) for the delivery address, as today.

## 6. Endpoints

### 6.1 Customer (permission `order:read:own` — any signed-in customer)

#### `POST /customer/replacements/evidence` — upload photos (optional step)

`multipart/form-data`, field name **`photos`**, 1–5 files. Each file must be a
JPEG, PNG, WebP, AVIF or GIF whose bytes match its declared type, at most
`MAX_UPLOAD_SIZE_MB` (default 5 MB) each. Photos go to private storage in the
customer's own folder.

**201**
```json
{
  "evidence": [
    {
      "publicId": "marketplace/orders/replacements/<userId>/k3j2…",
      "resourceType": "image",
      "format": "jpg",
      "bytes": 183422,
      "width": 1200,
      "height": 900,
      "originalFilename": "IMG_2041.jpg",
      "url": "https://… (signed, 5 min, for preview; may be null)"
    }
  ]
}
```

Keep the `publicId`s and send them as `evidence` when creating the request.

Errors:

| Status | `code` | When / message |
|--------|--------|----------------|
| **503** | `MEDIA_STORAGE_UNAVAILABLE` | Storage is not configured on this deployment (production today). Message: "Photo upload is not available yet. You can still send your request without photos." Checked before the files are read. Show that sentence and let the customer continue without photos. |
| 400 | `VALIDATION_ERROR` | More than 5 files, or a field other than `photos`: "Attach up to 5 photos in the \"photos\" field". |
| 400 | `VALIDATION_ERROR` | "Unsupported file type: <mime>"; "That file is not a supported image. Upload a JPEG, PNG, WebP, AVIF or GIF."; "That file’s contents do not match its declared image type."; empty-file message. |
| 400 | `PAYLOAD_TOO_LARGE` | "File is larger than the 5MB limit". |
| 422 | `VALIDATION_ERROR` | No file attached: `field: "photos"`, "Attach at least one photo". |
| 502 | `UPLOAD_FAILED` | Storage provider failed: "Failed to upload file". |

Tip: read `replacement.photoUpload.available` from the order detail first; when
it is `false`, do not offer the picker at all.

#### `POST /customer/orders/:orderId/replacements` — create a request

Body:

```json
{
  "itemId": "665f…a1",
  "quantity": 1,
  "reason": "DAMAGED",
  "description": "The glass jar arrived cracked and leaking.",
  "evidence": ["marketplace/orders/replacements/<userId>/k3j2…"]
}
```

| Field | Rule (error `field` / message) |
|-------|------|
| `itemId` | Required, 24-hex id of a line of this order. Malformed → `body.itemId` "Invalid id". Not on the order → 422 `body.itemId` "This item is not part of the order". |
| `quantity` | Required integer ≥ 1 (numeric strings are accepted). → `body.quantity` "Quantity must be a whole number" / "Quantity must be at least 1". Above the line's ordered quantity → 422 `body.quantity` "You can request a replacement for at most N (the quantity delivered)". |
| `reason` | Required, one of the five codes → `body.reason` "Reason must be one of: DAMAGED, DEFECTIVE, WRONG_ITEM, MISSING_PARTS, OTHER". |
| `description` | Required plain text, trimmed, newlines allowed, no control characters, **10–2000 characters** → `body.description` "Description is required" / "Description must be at least 10 characters" / "Description must be at most 2000 characters" / "Description contains characters that are not allowed". |
| `evidence` | Optional array of 0–5 `publicId`s returned by the upload endpoint **for this same customer** (duplicates are ignored). More than 5 → `body.evidence` "You can attach at most 5 photos". A handle not in the caller's own folder → 422 `body.evidence.<index>` "This photo was not uploaded from your account. Upload it again and retry." |

Any other body field (`deliveredAt`, `windowEndsAt`, `status`, `seller`, …) is
ignored.

**201** `{ "replacement": Replacement }` (status `REQUESTED`).

Errors:

| Status | `code` | `errors` | When |
|--------|--------|----------|------|
| 404 | `NOT_FOUND` | — | Not the caller's order (or unknown id): "Order not found". |
| 409 | `REPLACEMENT_NOT_ALLOWED` | `[{ "field": "notAllowedReason", "message": "<REASON>" }]` | Order-level reason from section 3 (`NOT_RETAIL`, `NOT_DELIVERED`, `DISPUTE_OPEN`, `ORDER_NOT_ELIGIBLE`, `WINDOW_EXPIRED`). `message` is a readable sentence. |
| 409 | `REPLACEMENT_ALREADY_REQUESTED` | `[{ "field": "notAllowedReason", "message": "ALREADY_REQUESTED" }]` | The line already has a request (also after it was decided, and for a double-submit). |
| 422 | `VALIDATION_ERROR` | per field (above) | Invalid body. |

Order of checks: ownership → order eligibility → item → existing request →
quantity → evidence.

#### `GET /customer/orders/:orderId/replacements`

**200** `{ "replacements": [Replacement, …] }` — this order's requests, oldest
first, no signed URLs. 404 "Order not found" if not the caller's order.

#### `GET /customer/replacements?status=&page=&limit=`

The caller's requests, newest first, paged (section 2). `status` optional (one
of the seven statuses); `page` ≥ 1 (default 1); `limit` 1–50 (default 20).
No signed URLs.

#### `GET /customer/replacements/:id`

**200** `{ "replacement": Replacement }` with signed `evidence[].url`. 404
"Replacement request not found" for anybody else's request.

Customers cannot change a request's status (there is no such route).

### 6.2 Seller (approved seller account with `return:manage`)

Only requests whose seller is the caller's own seller profile are visible.
Another seller's request is **404** "Replacement request not found". A
non-seller gets 403 "This account is not registered as a seller"; a seller that
is not APPROVED gets 403 with `errors: [{ field: "sellerStatus", message: <status> }]`.

#### `GET /vendor/replacements?status=&page=&limit=`

Paged list, newest first (same query rules as the customer list). Each item's
`allowedTransitions` is the seller's.

#### `GET /vendor/replacements/:id`

**200** `{ "replacement": Replacement }` with signed `evidence[].url`.

#### `POST /vendor/replacements/:id/status`

```json
{ "status": "APPROVED", "note": "Please keep the original packaging; our courier will collect it." }
{ "status": "REJECTED", "reason": "The seal on the product is unbroken.", "note": "optional" }
```

| Field | Rule |
|-------|------|
| `status` | Required, one of the seven statuses → `body.status`. Must be in the seller's allowed transitions (section 7). |
| `reason` | **Required when `status` is `REJECTED`**, 5–1000 chars → `body.reason` "Give a reason for rejecting (at least 5 characters)" (or "Reason must be at least 5 characters"). Ignored for other statuses. |
| `note` | Optional, up to 1000 chars → `body.note`. Shown to the customer in `history`. Use it to tell the customer how to hand the product back; the platform invents no charges or process of its own. |

**200** `{ "replacement": Replacement }` (no signed URLs).

Errors: 404 (not yours); 422 validation; **409**
`REPLACEMENT_TRANSITION_NOT_ALLOWED` "A replacement request cannot be moved
from X to Y." with `errors: [{ field: "body.status", message: "Allowed from X: A, B" }]`
(or "X is final"); **409** `REPLACEMENT_CHANGED_CONCURRENTLY` "This replacement
request was just changed by someone else. Reload it and try again." — reload
and re-render from the fresh `allowedTransitions`.

### 6.3 Admin (console access; `order:read:any` to read, `dispute:manage` to change)

#### `GET /admin/replacements?status=&page=&limit=`

Every request, newest first, paged; admin view (`buyerId`, `sellerId`,
`history[].by`). The read is recorded in the access audit log.

#### `GET /admin/replacements/:id`

**200** `{ "replacement": Replacement }` (admin view) with signed
`evidence[].url`. Recorded in the access audit log as a private-document access.

#### `POST /admin/replacements/:id/status`

```json
{ "status": "APPROVED", "note": "Courier report confirms damage in transit." }
{ "status": "REJECTED", "reason": "Item was used for months.", "note": "Final decision." }
```

Same as the seller endpoint, except: **`note` is required on every change**
(5–1000 chars → `body.note` "Note is required" / "Note must be at least 5
characters"), and the admin transition table applies (section 7). Same 404 /
409 / 422 errors.

## 7. Status machine

Statuses: `REQUESTED`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`,
`PICKUP_SCHEDULED`, `REPLACEMENT_DISPATCHED`, `COMPLETED`.
Active = everything except `REJECTED` and `COMPLETED`.

| From | Seller may move to | Admin may move to |
|------|--------------------|-------------------|
| `REQUESTED` | `UNDER_REVIEW`, `APPROVED`, `REJECTED` | same |
| `UNDER_REVIEW` | `APPROVED`, `REJECTED` | same |
| `APPROVED` | `PICKUP_SCHEDULED`, `REPLACEMENT_DISPATCHED` | + `REJECTED` (override) |
| `PICKUP_SCHEDULED` | `REPLACEMENT_DISPATCHED` | + `REJECTED` (override) |
| `REPLACEMENT_DISPATCHED` | `COMPLETED` | same |
| `REJECTED` | — (final) | `UNDER_REVIEW`, `APPROVED` (override / reopen) |
| `COMPLETED` | — (final) | — (final) |
| (customer) | — never | — |

Rules:
- Moving to `REJECTED` requires `reason`; it is stored in `rejectionReason` and in that history entry.
- Reopening a rejection (admin) clears `rejectionReason` and `closedAt`.
- Every change appends `{ status, at, by, byType, note, reason }` to the history and writes an audit entry (`REPLACEMENT_STATUS_CHANGED`; creation writes `REPLACEMENT_REQUESTED`).
- Changes are compare-and-set on the current status: of two simultaneous changes exactly one applies; the other gets 409 `REPLACEMENT_CHANGED_CONCURRENTLY`.

Suggested labels: Requested · Under review · Approved · Rejected · Pickup
scheduled · Replacement dispatched · Completed. Reasons: Damaged · Defective /
not working · Wrong item · Missing parts or accessories · Other.

## 8. Notifications

Created through the existing notification system (in-app list under
`/customer/notifications`, `/vendor/notifications`, `/admin/notifications`;
email/push per the user's preferences). They carry the request number, the
product name and a reason or status label — never the description, photos or
notes.

| Type | Recipient | When | Channels | Link |
|------|-----------|------|----------|------|
| `SELLER_REPLACEMENT_REQUESTED` | Seller (VENDOR inbox) | A request is created | in-app, email, push | `/vendor/replacements/<id>` |
| `ADMIN_REPLACEMENT_REQUESTED` | Every active admin | A request is created | in-app | `/admin/replacements/<id>` |
| `REPLACEMENT_STATUS_CHANGED` | Customer | Every status change (seller or admin) | in-app, email, push | `/orders/<orderId>` |
| `SELLER_REPLACEMENT_UPDATED` | Seller | A status change made by an **admin** | in-app | `/vendor/replacements/<id>` |

Notification `data` (template variables): `requestNumber`, `orderNumber`,
`productName`, and `reason` (label, e.g. "damaged") or `status` (label, e.g.
"Pickup scheduled"). The customer is not notified on create (the app shows its
own confirmation). Category is `ORDER` (admin: `ADMIN_OPS`).

The website/app routes the links above must exist: customer order detail
`/orders/:orderId` (already exists), seller desk `/vendor/replacements/:id`,
admin desk `/admin/replacements/:id`.

## 9. Settlement hold

While a request is **active**, the settlement release sweep
(`settlementService.releaseDueEntries`, used by the housekeeping job, the admin
"release" action, the seller balance read and payout requests) does **not**
move that seller's HELD earnings for that order to PAYABLE, even after their
release date has passed. When the request ends (`REJECTED` or `COMPLETED`) the
entries release on the next sweep, provided their own release date has passed.

Independently of any request, a retail order's earnings are never released
before the replacement window has fully closed plus a 15-minute margin
(00:15 IST on delivery date + 8), whatever `settlement.sellerHoldDays` is set
to; a longer configured hold still wins. B2B orders keep the configured hold
alone. The rule is `src/domain/sellerEarningsRelease.js`; see
`docs/SETTLEMENT.md` §5 ("When held earnings become payable"). No deduction or
adjustment is made for a replacement of any status. No ledger entry or payment record is
written or changed; earnings already released before the request was made are
not clawed back. If an admin reopens a rejected request before release, the
hold applies again.

## 10. Screens checklist (for the UI agents)

Customer (web + app):
1. Order detail: per line, show "Request replacement" when `replacement.items[i].canRequest`; otherwise, if `requestId`, show the status chip linking to the request; show the deadline from `replacement.windowEndsAt` while `eligibleNow`.
2. Request form: reason (5 options), quantity (1..line quantity), description (10–2000), optional photos (only when `photoUpload.available`; up to 5). On 503 `MEDIA_STORAGE_UNAVAILABLE` show "Photo upload is not available yet" and keep the form usable.
3. Request detail (`GET /customer/replacements/:id`): status, history with notes, rejection reason, photos via `evidence[].url`.
4. Optional "My replacement requests" list (`GET /customer/replacements`).

Seller: list with status filter, detail with photos and history, action buttons from `allowedTransitions` (reason box required for Reject, optional note).

Admin: list with status filter, detail, action buttons from `allowedTransitions`, note required on every action, reason required for Reject.
