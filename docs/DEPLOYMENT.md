# Deployment

One repository, two services. Both deploy from the same branch.

## Backend → Render

**Service settings**

| Field | Value |
|---|---|
| Type | Web Service |
| Root directory | `server` |
| Build command | `npm ci` |
| Start command | `npm start` |
| Health check path | `/health` |
| Node version | 20+ (set `NODE_VERSION=22` if you want to pin it) |

`render.yaml` in `server/` declares the same thing if you prefer blueprint deploys.

**Environment variables** — everything from `server/.env.example`, with these changed for
production:

```
NODE_ENV=production
LOG_LEVEL=info
MONGODB_URI=<your Atlas URI>
JWT_ACCESS_SECRET=<fresh secret, NOT the development one>
JWT_REFRESH_SECRET=<fresh secret, NOT the development one>
COOKIE_SAME_SITE=none
COOKIE_SECURE=true
CORS_ORIGINS=https://your-app.vercel.app
```

Do not set `PORT` — Render injects it.

**Two settings that are easy to get wrong and produce a login that silently fails:**

- `COOKIE_SAME_SITE=none` and `COOKIE_SECURE=true`. `vercel.app` → `onrender.com` is
  cross-site, so a `Lax` cookie is never sent and sessions never restore.
- `CORS_ORIGINS` must be the exact Vercel origin, no trailing slash. Add preview domains
  too if you use them.

**Atlas**: allow Render's outbound IPs under Network Access, or `0.0.0.0/0` if you accept
that trade-off. Use a dedicated database user with `readWrite` on this database only.

**Note on the free tier**: instances sleep after inactivity, so the first request after a
cold start takes 30–60 seconds. The frontend's axios timeout is 30s — raise it, or use a
paid instance, if that bites.

## Frontend → Vercel

| Field | Value |
|---|---|
| Framework preset | Vite |
| Root directory | `client` |
| Build command | `npm run build` |
| Output directory | `dist` |

`client/vercel.json` already sets the SPA rewrite, so deep links like `/dashboard` return
`index.html` instead of a 404.

**Environment variables**

```
VITE_API_URL=https://your-api.onrender.com
VITE_API_PREFIX=/api/v1
VITE_APP_NAME=Marketplace
```

`VITE_` variables are inlined at **build** time, not read at runtime — changing one
requires a redeploy, and anything in them is publicly visible in the bundle.

## Order of operations

1. Deploy the backend to Render, note its URL.
2. Run `npm run migrate` against the production database, before the instance takes
   traffic.
3. Set `VITE_API_URL` to that URL and deploy the frontend to Vercel.
4. Set `CORS_ORIGINS` to the Vercel URL and redeploy the backend.

Step 2 is not optional. Production sets `autoIndex: false` on purpose — an implicit index
build on boot is how a deploy stalls — so an index exists only if a migration created it,
and skipping the step ships a database with no unique constraints and ownership queries
that table-scan.

**Owner-gated migrations are never applied by a plain `npm run migrate`.** Migrations that
change accounts or business data are listed in `server/scripts/lib/migrationGates.js`
(today: `031-b2b-buyers-to-verification`). The runner shows them as `HELD` and skips
them; they run only with the owner's go-ahead and an explicit
`npm run migrate -- --allow=<name>`. So `migrate:status` may list a held migration as
pending: that is expected.

Step 4 is the one people forget. The frontend URL does not exist until step 3, so the
backend has to be updated afterwards.

## Post-deploy checklist

- [ ] `GET https://your-api.onrender.com/health` returns 200 with `database.status: "connected"`
- [ ] The frontend's home page shows the connectivity card green
- [ ] Register, sign out, sign back in — a **hard reload keeps you signed in** (this is
      the real test that the cross-site cookie is configured correctly)
- [ ] `npm run migrate` has been run against the production database —
      `npm run migrate:status` lists nothing pending
- [ ] `npm run create-admin` against the production database
- [ ] Production JWT secrets differ from the development ones
- [ ] `.env` is not in the repository (`git ls-files | grep .env` returns only `.env.example`)
- [ ] Atlas Cloud Backup is enabled and a test restore has been performed
- [ ] The boot log's `Maintenance scheduler started` line lists `notifications.deliver`
      (email and push delivery; see "Email and push delivery" below)
- [ ] The boot log shows no unexpected `[config]` warning — each one names a rail
      that is refusing to operate
- [ ] `PAYMENT_PROVIDER`, `PAYOUT_PROVIDER` and `EMAIL_PROVIDER` are not `mock`

## Backups

**This application does not take backups, and cannot.** It has no privileged
database credential beyond its own connection, no object storage of its own, and
no scheduler. Backup is an Atlas responsibility and an operator decision.

Before the first production deploy, confirm in the Atlas UI:

- **Cloud Backup is enabled** for the cluster (M10 and above have continuous
  backup; M0/M2/M5 have no backup at all — a free-tier cluster is not a
  production database and losing it loses every order).
- The snapshot schedule and retention are set deliberately.
- Someone has **performed a test restore** to a scratch cluster. A backup nobody
  has restored is a hypothesis.

Take a snapshot immediately before running migrations on an existing database.
The migrations here are index-only and additive, so the realistic risk is an
index build on a large collection rather than data loss — but the snapshot costs
minutes and the alternative does not bear thinking about.

## Rollback

Be precise about what can and cannot be undone.

**Code — fully reversible.** Redeploy the previous commit. Render keeps prior
deploys and Vercel keeps prior builds; both roll back from the dashboard without
touching the database.

**Migrations — forward-only, by design.** No migration in this project exports a
`down()`, and the runner has no revert command. That is deliberate rather than
missing: every migration to date creates indexes and nothing else, so there is
no state to reverse. Rolling the code back over a newer schema is safe — older
code simply never queries the newer indexes, which then cost a little write
throughput and nothing else.

If an index genuinely must be removed, drop it by name from the Atlas UI and
record why. Do not edit a historical migration to make the repository look
tidy: the runner checksums each file and would report the drift for ever after.

**Data — only from a backup.** There is no application-level undo for a
completed order, payment, settlement entry or payout. That is the point of the
immutable ledger. Recovering from bad data means an Atlas point-in-time restore,
which is why the section above matters.

## Providers and the notification sweep

Beyond the variables listed earlier, a fully operational deployment needs:

| Capability | Variables | Without them |
|---|---|---|
| Taking payment | `PAYMENT_PROVIDER` + `PAYMENT_WEBHOOK_SECRET` | payments refused; a live gateway without the secret refuses to **boot** |
| Paying sellers and affiliates | `PAYOUT_PROVIDER` + `PAYOUT_FINGERPRINT_SECRET` | payouts refused; destinations cannot be registered |
| Email | `EMAIL_PROVIDER` + `EMAIL_FROM` + `EMAIL_API_KEY` | deliveries recorded as SKIPPED; in-app notifications unaffected |
| Sponsored ads | `ADS_PLACEMENT_SECRET` | placements fail to sign |

`mock` is refused in production for payment, payout and email, with no override
flag. See `docs/HARDENING.md` §1 for which misconfigurations stop the boot.

**Email and push delivery runs inside the API — no external cron is needed.**
The in-process maintenance scheduler (job `notifications.deliver`) sends due
deliveries and recovers ones a crashed worker left mid-send, every
`NOTIFICATION_SWEEP_INTERVAL_MS` (unset: `60000`, one minute, when `NODE_ENV=production`; off on any other
machine unless set — see docs/GETTING_STARTED.md). Several instances
may run it at once: each delivery is claimed with one conditional update, and a
retried send reuses the same provider idempotency key. Earlier versions of this
guide asked for an external cron calling the admin endpoint with an admin access
token; that token expires after 15 minutes, so such a cron stops working on its
own. Remove any cron set up that way — it is harmless, but no longer needed.

The job is **off** wherever `PAYMENT_SWEEP_INTERVAL_MS=0` (the setting for a
machine that must not act on a shared database), and
`NOTIFICATION_SWEEP_INTERVAL_MS=0` turns it off on its own. **With it off, no
email or push is sent** unless something else calls
`POST /api/v1/admin/notification-deliveries/process` (permission
`NOTIFICATION_MANAGE`). That endpoint also stays for draining a backlog by hand;
see §4 of `docs/RELEASE_READINESS.md`.

## Rotating a leaked secret

Change `JWT_ACCESS_SECRET` and redeploy — every outstanding access token becomes invalid
within one refresh cycle. Changing `JWT_REFRESH_SECRET` also invalidates every stored
refresh token hash, signing everyone out. That is the intended blast radius.
