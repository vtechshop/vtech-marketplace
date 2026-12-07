# Getting started

## Requirements

- Node.js 20+ (developed on 22.23.1)
- npm 10+
- A MongoDB database — Atlas free tier is fine; a local `mongod` needs one extra step (below)
- A Cloudinary account (optional; the API runs without it and uploads stay disabled)

### MongoDB must be a replica set

Multi-document atomicity — stock reservation, order creation, settlement — goes through
`withTransaction` in `server/src/utils/withTransaction.js`, and MongoDB offers transactions
only on a replica set. A standalone `mongod` rejects them outright, so those paths would
fail locally while passing in production. That is also why the test suite boots
`mongodb-memory-server` as a single-node replica set rather than a standalone.

**Atlas** is a 3-node replica set already — nothing to do.

**Docker** is what this project is developed against locally, and it is the shortest path
to a replica set. Create the container once:

```bash
docker run -d --name mp-mongo -p 27017:27017 \
  --restart unless-stopped \
  mongo:8 --replSet rs0 --bind_ip_all

docker exec mp-mongo mongosh --quiet --eval 'rs.initiate()'
```

`--restart unless-stopped` is not optional in practice. Without it the container does not
come back when Docker Desktop restarts, and the failure is silent and misleading: the API
refuses to boot, the Vite proxy answers `502 Bad Gateway`, and the browser says "Could not
load the storefront" — none of which mentions a database. An existing container can be
corrected in place, without recreating it or touching its data:

```bash
docker update --restart unless-stopped mp-mongo
```

Day to day there is nothing to start; if the container is stopped, `docker start mp-mongo`
brings it back with its data. `npm run dev` checks this before it starts anything and says
so if the database is unreachable.

**A local `mongod`** must be started as a single-node replica set and initiated once:

```bash
mongod --dbpath /path/to/data --replSet rs0
```

Then, in a second shell — once per data directory, not on every start:

```bash
mongosh --eval 'rs.initiate()'
```

`rs.initiate()` records the host it sees, so if the driver hangs discovering members that
do not resolve, connect to the one node directly:

```
MONGODB_URI=mongodb://127.0.0.1:27017/marketplace?directConnection=true
```

A standalone `mongod` is no longer good enough for anything but browsing. Placing an order
reserves stock inside the same transaction as the order write (`order.service.js`), paying
for one opens another (`payment.service.js`), and settlement writes its ledger entries in a
third. On a standalone those paths fail outright, so the storefront looks fine right up to
the moment a customer checks out. The test suite boots `mongodb-memory-server` in
replica-set mode for the same reason.

## Setup

### 1. Backend

```bash
cd server
npm install
cp .env.example .env
```

Fill in `.env`:

```bash
# Generate each secret separately — they must differ
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

| Variable | Notes |
|---|---|
| `MONGODB_URI` | Atlas: `mongodb+srv://user:pass@cluster.mongodb.net/?retryWrites=true&w=majority` |
| `JWT_ACCESS_SECRET` | ≥32 chars |
| `JWT_REFRESH_SECRET` | ≥32 chars, **different** from the access secret |
| `CORS_ORIGINS` | Comma-separated, no trailing slash |

Then:

```bash
npm run dev
```

Expected output:

```
INFO  Starting marketplace API
INFO  MongoDB connected { host: '…', database: 'marketplace' }
INFO  API listening on http://localhost:5000
```

The app validates the whole environment at boot and exits with a readable list if
anything is missing, so a bad `.env` fails immediately rather than at the first request.

### 2. Frontend

```bash
cd client
npm install
cp .env.example .env
npm run dev
```

Leave `VITE_API_URL` **empty** locally. Requests then go to `/api` on the Vite origin and
the dev proxy forwards them to `localhost:5000` — which keeps the refresh cookie
same-origin and avoids needing `SameSite=None` just to develop.

Open <http://localhost:5173>. The **Backend connectivity** card on the home page runs a
live call to `/api/v1/health`; green means env config, proxy, CORS, routing and the
response envelope are all working.

### 3. Verify

```bash
cd server && npm run smoke
```

Registers a throwaway vendor, signs in, reads the profile, confirms the vendor is denied
the admin listing, rotates the refresh token, confirms reuse of an old token is caught,
signs out, and deletes the test data.

### 4. Create an admin

```bash
cd server
npm run create-admin -- --email you@example.com --password 'Str0ngPassword' --name "Your Name"
```

`ADMIN` cannot be requested at signup — the registration schema rejects it. This script is
the only path, and it promotes the account if the email already exists.

## Environment variables

### server/.env

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | Controls logging format and error verbosity |
| `PORT` | `5000` | Render overrides this |
| `API_PREFIX` | `/api` | Mount point; must match `VITE_API_PREFIX` |
| `LOG_LEVEL` | `info` | `error` \| `warn` \| `info` \| `debug` |
| `MONGODB_URI` | — | **Required** |
| `MONGODB_DB_NAME` | — | Overrides the database in the URI |
| `JWT_ACCESS_SECRET` | — | **Required**, ≥32 chars |
| `JWT_REFRESH_SECRET` | — | **Required**, ≥32 chars, different |
| `JWT_ACCESS_EXPIRES_IN` | `15m` | Short by design |
| `JWT_REFRESH_EXPIRES_IN` | `30d` | Session length |
| `BCRYPT_SALT_ROUNDS` | `12` | 10–15 |
| `REFRESH_COOKIE_NAME` | `mp_refresh_token` | |
| `COOKIE_SAME_SITE` | `lax` | `none` in production (cross-site) |
| `COOKIE_SECURE` | `false` | `true` in production |
| `COOKIE_DOMAIN` | — | Leave empty unless sharing a parent domain |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated allowlist |
| `RATE_LIMIT_WINDOW_MS` | `900000` | 15 minutes |
| `RATE_LIMIT_MAX` | `300` | Per window, per IP |
| `AUTH_RATE_LIMIT_MAX` | `20` | Failed credential attempts per window |
| `CLOUDINARY_CLOUD_NAME` | — | Optional |
| `CLOUDINARY_API_KEY` | — | Optional |
| `CLOUDINARY_API_SECRET` | — | Optional |
| `CLOUDINARY_FOLDER` | `marketplace` | Root folder for all assets |
| `MAX_UPLOAD_SIZE_MB` | `5` | Per file |
| `NOTIFICATION_SWEEP_INTERVAL_MS` | unset: 1 minute in production, **off** elsewhere | Sends email and push. `0` is always off. See below |

### Email and push delivery on a development machine

The API sends waiting email and push notifications on a timer. Outside
production that timer is **off unless you set `NOTIFICATION_SWEEP_INTERVAL_MS`**,
and it is also off whenever `PAYMENT_SWEEP_INTERVAL_MS=0`.

**If your `MONGODB_URI` points at a database anyone else uses** — a shared Atlas
cluster, staging, production — **leave `NOTIFICATION_SWEEP_INTERVAL_MS` unset.**
Turned on, your machine claims that database's waiting deliveries and, with the
default mock provider, marks them sent: the real recipients never get them, and
the real server never retries them. Set it (for example `60000`) only on a
machine whose database is its own, or one you intend to deliver for. In-app
notifications appear either way; only email and push wait for the timer.

### client/.env

Everything here ships to the browser. **Never put a secret in a `VITE_` variable.**

| Variable | Local | Production |
|---|---|---|
| `VITE_API_URL` | empty (use the proxy) | `https://your-api.onrender.com` |
| `VITE_API_PREFIX` | `/api/v1` | `/api/v1` |
| `VITE_APP_NAME` | `Marketplace` | |

## Troubleshooting

**`Invalid environment configuration` at startup**
The list under it names each missing or invalid variable. Secrets must be ≥32 characters.

**`MongooseServerSelectionError`**
Your IP is not on the Atlas allowlist (Network Access → add your IP, or `0.0.0.0/0` for
development), or the password in the URI is not URL-encoded. A password containing `@`,
`:`, `/` or `#` must be percent-encoded.

**`Transactions require a replica set`**
The raw driver form is `Transaction numbers are only allowed on a replica set member or
mongos`. `MONGODB_URI` points at a standalone `mongod`. Everything non-atomic keeps
working, which is what makes this one confusing. Restart it with `--replSet` and run
`rs.initiate()` (see **MongoDB must be a replica set** above), or point the URI at Atlas.

**Frontend shows "Cannot reach the server"**
The backend is not running, or it is on a different port than the proxy target. Check
`server` logs and `VITE_DEV_API_PROXY`.

**CORS error in the browser console**
`CORS_ORIGINS` must contain the exact frontend origin — scheme, host, port, no trailing
slash. Restart the backend after changing it.

**Signed out on every page reload**
Expected in part: the access token is held in memory and is gone after a reload. The
session is restored from the refresh cookie on boot. If it is *not* restored, the cookie
is not reaching the server — in production that means `COOKIE_SAME_SITE=none` and
`COOKIE_SECURE=true`, since Vercel→Render is cross-site.

**`Port 5000 is already in use`**
Almost always a second `npm run dev`. `npm run dev` now refuses to start in that case and
names the PID holding the port, so the usual answer is "you already have a backend — use
it". Note that Node prints four `API listening on http://localhost:5000` lines *before* the
bind fails on Windows, so a duplicate start reads like a server that crashed for no reason;
the `Port 5000 is already in use` line at the end is the real outcome.

Run `npm run dev:check` on its own to see the state. If the port is held by something that
is *not* this API, identify it before doing anything to it — `netstat -ano | findstr :5000`
then `tasklist /FI "PID eq <pid>"`. Killing whatever happens to be on 5000 is how an
unrelated service gets stopped. Changing `PORT` in `server/.env` is a valid last resort, but
`VITE_DEV_API_PROXY` in `client/.env` has to match or the Vite proxy will keep forwarding to
a port with nothing behind it.

**Uploads return 503**
Cloudinary credentials are not set. All three of `CLOUDINARY_CLOUD_NAME`,
`CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` are needed.
