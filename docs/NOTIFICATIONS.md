# Notifications

Phase L.

A reliable way to tell customers, vendors, affiliates and administrators what
happened — without any of it being able to break the thing that happened.

---

## 1. The rule everything else follows

**A failed email must never roll back an order.**

Nothing in the notification domain runs inside a business transaction. Every
notification is produced by a subscriber on the domain event bus, which fires
*after* the commit and swallows handler failures. An SMTP host being down cannot
fail a payment, a payout, or a dispute resolution.

The corollary is that an event **can be lost**, and that is only survivable
because every handler is **idempotent AND derivable from domain state** — the
same property Phases H and K already depend on.

---

## 2. Architecture

```
domain service          (payment, fulfilment, payout, …)
   ↓  emit() after commit
domain/events.js        ONE bus, one registry
   ↓
notification.subscribers.js     the entire coupling
   ↓
notification.service.js         creates the intent + in-app copy
   ↓                            ↓
Notification (in-app)      NotificationDelivery (email outbox)
                                ↓  claimed by a worker, leased
                           email provider
```

### One bus, not two

Phase H introduced an order-shaped event bus. Phase L needs ~40 facts that are
not orders, so the registry moved to `domain/events.js` and
`domain/orderEvents.js` became a thin facade re-exporting `ORDER_EVENTS`, `on`
and `emit` from it.

Phases E, F, G, H and K import from the old path and were **not touched** —
deleting the file would have meant editing five stable services to change
nothing but an import line. There is exactly one registry; that file is one of
two doors into it.

### Four models

| Model | What it is |
| --- | --- |
| `Notification` | The intent **and** the in-app notification. Has `readAt`. |
| `NotificationDelivery` | One channel's attempt. Only channels that can fail get a row — there is no IN_APP delivery, because in-app "delivery" is the row existing. |
| `NotificationTemplate` | Versioned text. Never edited, only superseded. |
| `NotificationPreference` | One row per user, optional; a missing row means defaults. |

**No second identity.** There is no `NotificationUser`, no
`VendorNotificationAccount`. A vendor is a `User` with a seller profile who reads
their notifications as themselves.

---

## 3. Status does not gate visibility

`Notification.status` is the aggregate dispatch state — has the email finished
trying. The in-app list filters on `channels` containing `IN_APP` and **nothing
else**.

A notification whose email permanently failed is still in the recipient's list,
because the in-app copy was never in doubt. Reading `status` to decide what to
show would make an SMTP outage look like a platform that stopped telling anybody
anything.

---

## 4. Idempotency

Every notification's `idempotencyKey` is UNIQUE and derived from the source
entity, the recipient and the type:

```
order:<orderId>:user:<userId>:ORDER_DELIVERED
seller:<sellerId>:user:<userId>:SELLER_APPROVED
payout:<payoutId>:user:<userId>:PAYOUT_PAID
```

A replayed event, a retried request, or two instances handling the same event all
compute the same string and the second insert is refused by **MongoDB** — not by
an `if (!existing)` that two concurrent callers would both pass.

**The recipient is in the key** because one event legitimately notifies several
people — a dispute tells the buyer, the seller and every administrator — and they
must not collide with each other.

Where a fact can recur, the scope carries the discriminator: a refund key
includes the cumulative refunded total, a quotation revision includes the
version, a dispute response includes the response count. So a genuinely new
event notifies again while a replay of the same one does not.

`NotificationDelivery` is additionally unique on `{ notification, channel }`, so
even two callers past the first guard cannot produce two email lifecycles.

---

## 5. Templates are strings with holes, not programs

The only syntax is `{{variableName}}`. No conditionals, no loops, no filters, no
expressions, no property access, no function calls, no `eval`, no library.

That is the security design. Every template engine that supports logic has had a
server-side template injection CVE, because "evaluate this string" plus "an
administrator can edit this string" equals remote code execution. **A template
that cannot express logic cannot express an exploit.**

### Three independent defences

1. **Every substituted value is HTML-escaped.** A seller named
   `<script>alert(1)</script>` produces that text in an inbox, not a payload.
   Escaping is in the renderer, so no caller can forget it.
2. **The variable name must be in the type's allowlist**, declared in
   `constants/notifications.js`. A template referencing `{{bankAccount}}` is
   refused **at save time**, not discovered blank in production.
3. **Only allowlisted data is available.** `notification.service.js` filters the
   payload before it reaches the renderer, so an unknown variable has no value to
   find even if the first two were bypassed.

A missing variable renders **empty**, never as the placeholder — `Your order
shipped via` is better than `Your order shipped via {{carrier}}`, which looks
broken in a way that erodes trust in every other message.

### Versioning

Publishing creates a new version and deactivates the old one. Every notification
records the `templateVersion` that rendered it, and the model refuses edits and
deletes at the schema level.

Correcting a typo today does not rewrite what somebody was told last month —
including, potentially, the amount in a payout notification.

A partial unique index enforces one **active** template per
`(type, channel, locale)` while keeping every superseded version.

### Templates are optional

`DEFAULT_TEMPLATES` is the built-in fallback, so a deployment with an empty
templates collection still notifies people. Requiring a seed fails in the
quietest possible way: no error, just a platform where nobody is ever told
anything.

---

## 6. Delivery: four mechanisms

### 1. The claim is atomic and conditional

```js
findOneAndUpdate(
  { _id, status: {$in: [PENDING, RETRYING]}, nextAttemptAt: {$lte: now} },
  { status: PROCESSING, leaseUntil: now + lease }
)
```

Ten workers racing: one gets a document, nine get `null`. Getting `null` is a
normal outcome, not an error.

### 2. The lease makes a crash survivable

A claim stamps `leaseUntil`. If the process dies mid-send, nothing resets the
row — but the lease expires and the next sweep treats it as claimable.

Without that, a delivery whose worker was killed sits in `PROCESSING` forever:
excluded from the retry query, never sent, never reported. That is the quietest
way for a notification system to stop working.

The claim filter therefore accepts *either* a due `PENDING`/`RETRYING` row *or* a
`PROCESSING` row whose lease has expired.

### 3. The provider key is derived, never regenerated

`notification-delivery:<_id>` — a pure function of the delivery id. Every attempt
computes the same string, so a provider that supports idempotency recognises a
retry rather than sending a second copy.

### 4. Failures are classified before they are retried

| Kind | Examples | Behaviour |
| --- | --- | --- |
| `PERMANENT` | invalid address, rejected content | **Never** retried |
| `TRANSIENT` | timeout, rate limit, 5xx | Retried with backoff, bounded |
| `UNKNOWN` | provider did not answer | **Not** retried automatically |

Retrying a permanent bounce burns attempts and damages sender reputation with the
provider, which affects every other recipient.

A provider **throw** (DNS, socket) is `UNKNOWN`, not failure — treating it as
failure would schedule a retry that might double-send.

### Retry policy

`NOTIFICATION_RETRY_MINUTES` (default `1,5,30`), the last value repeating, capped
by `NOTIFICATION_MAX_ATTEMPTS` (default 3). **Minutes, never seconds:** a
sub-minute retry loop against a provider already rate-limiting you is a denial of
service you are running against yourself.

---

## 7. On exactly-once, honestly

**There is none, and this system does not claim one.**

If a provider accepts a message and the response is lost, nothing on this side
can distinguish that from a message that never arrived. The delivery says
`UNKNOWN` and stops, rather than retrying into a duplicate or claiming a success
it did not observe.

What is guaranteed: **at-least-once with bounded attempts and an honest
UNKNOWN**, which is what email actually supports.

### On the outbox, equally honestly

A strict transactional outbox would write the notification row *inside* the
business transaction. This does not — the event seam fires after commit, and
changing that would mean editing payment, fulfilment, payout and six other stable
services to take a notification dependency, which is precisely the coupling L62
forbids.

What holds instead:

- **The email side IS a true outbox.** The delivery row is committed before any
  provider is contacted, so a crash mid-send loses nothing.
- **The intent side is recoverable rather than atomic.** Every subscriber reads
  domain state to build its payload and is idempotent on a deterministic key, so
  a lost event can be replayed from the domain.

Not exactly-once. Recoverable, and never able to roll back a business
transaction.

---

## 8. Preferences

Every category is **on by default**. These are transactional notifications about
things the person did or that happened to their money — not marketing. There is
no marketing category and no promotional channel anywhere in this domain.

### What cannot be switched off

`ACCOUNT`, `PAYMENT`, `PAYOUT` — the `CRITICAL_CATEGORIES`.

Not because they matter more to us, but because they are the only channel through
which a person learns that their account state changed or that money moved. "I
turned off emails" is not informed consent to miss a failed payout, and an
unsubscribe link that silences a security alert is a vulnerability wearing a
courtesy's clothes.

`NotificationPreference.emailEnabledFor()` is the single place that decision is
made, and it checks criticality **first**, before any stored preference.

A critical category sent in a patch is **accepted and ignored**, not rejected —
a 400 for "I tried to switch off payout emails" is a confusing answer to a
reasonable request. The response names them in `ignoredCritical` so the UI can
explain the fixed toggle.

**Preferences narrow, never widen.** A type declared `IN_APP`-only can never
start sending email because of a stored preference.

---

## 9. Links cannot become an open redirect

Every notification's `link` is built **server-side** by the type's own `link()`
function and validated against an allowlist of shape:

```js
/^\/[A-Za-z0-9/_.~-]*$/     // a single leading slash, then path characters only
&& !link.includes('//')     // protocol-relative, ANYWHERE, not just at the start
&& !link.includes('..')     // traversal
```

An allowlist, not a blocklist, so there is no next attack to write another rule
for. Each exclusion earns its place:

- `//` **anywhere** — a leading `//evil.example` is read as external, and a `//`
  further along is how an interpolated id smuggles one in
  (`/orders///evil.example` passes a naive "starts with one slash" check).
- `:` — any scheme, **including `javascript:`**, which has no slashes and slips
  straight past a `://` check.

A link that cannot be built safely is `null`, and the UI renders a non-clickable
notification. Silently repairing a hostile value would leave something
plausible-looking that nobody audits.

---

## 10. Data exposure

`data` holds **only** the variables the type declares. A subscriber that passed a
whole order document stores the allowlisted fields and drops the rest — objects
are dropped entirely rather than becoming `[object Object]`.

Never in a payload: password hashes, payment credentials, bank details, private
seller documents, dispute evidence, ledger rows, or another party's identity.

**Dispute notifications** carry a case number, a reason *code* and a link —
never the description, the evidence or the correspondence. An email is forwarded
far more often than a login is shared.

**Affiliate notifications** carry the order number and the amount — never the
customer, the seller, or the order id. Phase H made that choice for the
commission DTO and it holds here.

**Vendor notifications** carry only that vendor's own order lines.

`toRecipientJSON()` exposes no `data`, no `idempotencyKey`, no `status`, no
`channels`. `NotificationDelivery.toAdminJSON()` **masks the address** —
`a•••e@example.com` — because a monitoring screen is shoulder-surfed,
screenshotted into tickets and pasted into chat far more often than a database
is.

---

## 11. Ownership

`req.auth.userId` is passed to the service as part of the **filter**. No handler
reads a recipient from a param, a query or a body, so there is no shape of
request that returns or modifies somebody else's notification.

A stranger's notification id matches nothing and produces **404, never 403** —
confirming an id exists turns a guess into an enumeration oracle.

The router is a **factory mounted four times** rather than four controllers. Four
copies would be four places to fix an ownership bug and a certainty that one gets
missed. It also **authenticates itself**, because only some of its four parents
apply `authenticate` before their sub-routers.

`recipientType` scopes each listing, so an account that both sells and promotes
sees two separate inboxes rather than one mixed pile.

---

## 12. Configuration

### Environment — infrastructure, never the database

| Variable | Default | Notes |
| --- | --- | --- |
| `EMAIL_PROVIDER` | `mock` | **Refused in production**, no override |
| `EMAIL_FROM` | — | **Email is disabled without it** |
| `EMAIL_API_KEY` | — | Never in `PlatformSetting` |
| `EMAIL_WEBHOOK_SECRET` | — | Declared; nothing consumes it yet |
| `NOTIFICATION_MAX_ATTEMPTS` | `3` | Bounded, deliberately |
| `NOTIFICATION_RETRY_MINUTES` | `1,5,30` | Last value repeats |
| `NOTIFICATION_LEASE_MINUTES` | `5` | Crash-recovery window |

The transport is named by the **environment**, never by a setting. An email
provider named by anything an administrator can edit would let a compromised
console redirect every notification through a transport of the attacker's
choosing, carrying our sender identity.

### When email is not configured

Notifications are still created and still appear in-app. Email deliveries are
recorded as `SKIPPED` — **not** as sent. A platform that recorded them as SENT
while nothing left would not be discovered until somebody asked why they never
got their order confirmation, and by then every record would say SENT.

`getEmailProvider()` returns `null` rather than throwing, unlike the payout
registry: a payout with no rail must refuse loudly because money is involved,
whereas a missing SMTP setting must not break an order flow.

---

## 13. Manual configuration a live deployment needs

1. **Write an email provider** against
   `src/services/notification/provider.contract.js`, register it in
   `providers/index.js`, and set `EMAIL_PROVIDER`. There is deliberately no
   half-written SendGrid module in the tree.
2. **Set `EMAIL_FROM`** to a real sender identity on a domain with SPF/DKIM.
3. **Set `EMAIL_API_KEY`** for that provider.
4. **The delivery sweep runs itself.** The API's in-process scheduler runs
   `recoverStale()` then `processDue()` every `NOTIFICATION_SWEEP_INTERVAL_MS`
   (unset: one minute in production, off elsewhere unless set; job
   `notifications.deliver`). It is off wherever
   `PAYMENT_SWEEP_INTERVAL_MS=0` or `NOTIFICATION_SWEEP_INTERVAL_MS=0` — then
   call `POST /admin/notification-deliveries/process` from your own scheduler
   instead. The admin screen has a button so an operator can drain a backlog
   without shell access.
5. **Watch `/admin/notification-delivery`.** `UNKNOWN` deliveries do not resolve
   themselves.

---

## 14. Routes

### Every audience — the same router, four mounts

| Method | Path |
| --- | --- |
| GET | `/{customer,vendor,affiliate,admin}/notifications` |
| GET | `…/notifications/unread-count` |
| POST | `…/notifications/read-all` |
| POST | `…/notifications/:id/read` |
| GET · PATCH | `…/notifications/preferences` |

**No permission guard.** Reading your own notifications is part of having an
account; ownership is the query scope.

### Admin operations

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/admin/notifications-admin`, `/:id` | `NOTIFICATION_READ_ANY` |
| GET | `/admin/notification-deliveries`, `/exceptions` | `NOTIFICATION_READ_ANY` |
| POST | `/admin/notification-deliveries/:id/retry` | `NOTIFICATION_MANAGE` |
| POST | `/admin/notification-deliveries/process` | `NOTIFICATION_MANAGE` |
| GET · POST | `/admin/notification-templates`, `/catalogue`, `/preview` | `NOTIFICATION_TEMPLATE_MANAGE` |
| GET | `/admin/notification-preferences/:userId` | `NOTIFICATION_READ_ANY` |

Three permissions, because they are three jobs: reading delivery records,
retrying a real email to a real person, and rewriting the text that goes out
under the platform's name.

**There is no endpoint that marks a delivery SENT**, and no `PATCH`/`DELETE` on a
template. An administrator can read a user's preferences for support but cannot
write them — a platform that could silence a category for everybody is the
opposite of what a preference system is for.

---

## 15. What was deliberately not built

- **No WebSockets.** The unread count polls every 60 seconds against a partial
  index holding only unread rows. A socket would mean a connection to hold open,
  a reconnect strategy, an auth handshake and a scaling story, to avoid one cheap
  query. The API is shaped so a real-time transport can be added later without
  touching the components.
- **No SMS, WhatsApp or push.** The provider interface is shaped so adding one is
  a new module, but a half-written integration that looks finished is how a
  platform silently fails to reach anybody.
- **No marketing email, and no unsubscribe-all.** Adding either needs a consent
  record, not a default.
- **No aggressive retention.** Notification history is how a person answers "was
  I told about this?", asked precisely when something has gone wrong. Expiring it
  would also retire the idempotency guard, so an old event could be replayed and
  re-sent.
- **No admin "send notification" endpoint.** Notifications are produced by facts,
  not by people. One that could be composed by hand would be one that can be
  composed by anybody who reaches an admin session.

---

## 16. Test coverage

`server/tests/integration/notifications.api.test.js` — 83 specs, ordered by what
a wrong answer costs:

1. The renderer substitutes, escapes, and evaluates nothing — every injection
   attempt comes back byte for byte. Every built-in template is checked against
   its own declared allowlist.
2. Notifications actually fire on payment, shipment, RFQ, quotation and seller
   status, with the right audience and no duplicates for one fact.
3. A replayed event, and ten concurrent creations, produce exactly one
   notification; one event notifying several people does not collide.
4. Ownership: cross-customer, cross-vendor and cross-affiliate reads all refused;
   404 not 403; a multi-role account gets separate scoped inboxes.
5. Payloads drop anything outside the allowlist — password hashes, bank details
   and third-party emails are absent from storage; hostile links become `null`.
6. Permanent failures never retry; transient ones back off and stop; unknown
   parks; a transport throw is unknown; the in-app copy survives all of it.
7. Ten workers claim once; a dead worker's lease is recovered; a live one is not
   stolen from; an admin retry racing the worker leaves a coherent state.
8. Preferences suppress email but not in-app; critical categories cannot be
   silenced even with the master switch off; one user cannot edit another's.
9. A client cannot set a status, a read flag, a recipient, or create a
   notification for somebody else; an admin cannot mark a delivery SENT.
10. Templates version rather than edit; old notifications keep their wording;
    undeclared variables are refused; edits and deletes are refused at the model.
