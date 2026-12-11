# Mobile app

React Native + Expo, sharing the existing backend with the web client. What was
built, what was deliberately not, and what an operator must configure.

---

## 1. Where it sits

```
server/    Node + Express + MongoDB — the single source of truth
client/    React + Vite web application        }  two clients,
mobile/    React Native + Expo (Android, iOS)  }  one API
```

The backend was not rebuilt, extended into a second service, or given a
mobile-specific database. Both clients call the same routes, receive the same
DTOs and are refused by the same permission guards.

**Stack:** Expo SDK 57 · React Native 0.86 · React 19 · TypeScript 6 ·
Expo Router (file-based) · TanStack Query · expo-secure-store · Zod.

Every dependency was checked for Android + iOS + Expo support before being
added, and `npx expo-doctor` passes 21/21.

---

## 2. The one backend change mobile required

The refresh token has always travelled as an **httpOnly cookie**. That is right
for a browser — page script cannot read it, so an XSS cannot steal a 30-day
credential. A native app cannot use it:

- React Native delegates cookies to the platform HTTP stack, and whether one
  survives an app restart depends on the platform and build type.
- The JS layer cannot **read** the cookie, so it cannot move the session into
  the Keychain/Keystore where a native credential belongs.
- It cannot reliably **clear** it, which is what sign-out and account switching
  actually need.

So `server/src/modules/auth/nativeClient.js` adds an opt-in: a request carrying
`X-Client: mobile` also receives `refreshToken` in the body, and may send one
back in a body. **Without the header nothing changes** — same status, same
response keys, same cookie, same refusal to put the token in a body. Asserted by
`tests/integration/nativeAuth.api.test.js` at the level of the whole key set, so
a regression that starts leaking the token to browsers fails a test.

Nothing else moved: `authService.refresh()` already took a raw token string, so
rotation, reuse detection, revocation and expiry are untouched. A native session
is the same session arriving by a different door.

---

## 3. The rule the app is built around

**The server decides. The app presents.**

The mobile client contains no business rules. It does not work out whether an
order may be cancelled, whether stock is available, whether a refund is allowed,
whether a quotation may be accepted, or what an order costs. Where a decision is
needed, the server sends it:

```ts
const { order, canCancel, canConfirmDelivery } = detail;   // from the API
{canCancel ? <Button title="Cancel order" … /> : null}     // rendered, not computed
```

Duplicating the order state machine on a client is how a Cancel button appears
on an order the server will refuse to cancel — and how two clients start
disagreeing about the same order. Totals come from
`/customer/orders/checkout-summary`, so the amount shown and the amount charged
are the same number from the same place.

---

## 4. Security

| Concern | How it is handled |
|---|---|
| Refresh token | `expo-secure-store` — iOS Keychain / Android Keystore, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, never AsyncStorage |
| Access token | Memory only. Fifteen-minute life; persisting it buys nothing and every place it could be written is a place it could leak |
| Secrets in the bundle | **Zero.** The only configuration value is an API URL. Scan: 38 source files, 0 findings |
| Logging | Method, path and status, in development only. Never a header, body or token — asserted by test across all five console channels |
| Deep links | Only in-app paths are followed. `javascript:`, `//host`, absolute URLs and scheme-bearing links are refused |
| Authorisation | Entirely server-side. Hiding a menu row is presentation; every endpoint is guarded by `authorize(PERMISSIONS.…)` |
| Transport | `NSAppTransportSecurity.NSAllowsArbitraryLoads: false`, and a production build refuses a non-HTTPS API URL |

### Android permissions

The effective release manifest requests **INTERNET, POST_NOTIFICATIONS, VIBRATE**
and legacy storage read/write (`maxSdkVersion=32`, for picking a photo).

`RECORD_AUDIO`, `CAMERA` and `SYSTEM_ALERT_WINDOW` arrive transitively from
dependencies and are **blocked** in `app.config.ts`. Left alone, a shopping app
would ship asking for the microphone — which Play Console flags, reviewers
reject, and users are right to be suspicious of. The debug manifest re-adds
`SYSTEM_ALERT_WINDOW` so the development overlay still works.

---

## 5. Environments

`app.config.ts` is a function, not a static `app.json`, so three things vary by
environment — and one of them is dangerous to get wrong.

| | development | staging | production |
|---|---|---|---|
| Bundle id | `com.marketplace.app.dev` | `com.marketplace.app.staging` | `com.vtech.khiranamart` (Google Play; permanent) |
| Scheme | `marketplace-dev` | `marketplace-staging` | `marketplace` |
| API | `10.0.2.2:5000` default | must be set | must be set |

**A production build FAILS** if `EXPO_PUBLIC_API_URL` is missing, is not
`https://`, or points at a loopback address. Verified:

```
production, no URL              → build fails, names the variable
production, http://localhost    → build fails
production, http://api.example  → build fails ("token travels on every request")
production, https://api.example → builds, as com.vtech.khiranamart
```

**Release signing.** A release build is signed with the operator's own key,
never the debug key: staging with the staging keystore
(`plugins/withStagingReleaseSigning.js`, `MARKETPLACE_STAGING_*`), the Play app
with the Google Play UPLOAD key (`plugins/withPlayUploadSigning.js`,
`AGRIMARKET_UPLOAD_*`). The values live in `%USERPROFILE%\.gradle\gradle.properties`
and the keystores in `%USERPROFILE%\keys`, outside the repository; a release
build without them fails. To build the Play bundle:

```
EXPO_PUBLIC_APP_ENV=production EXPO_PUBLIC_API_URL=https://… npx expo prebuild --platform android --clean
cd android && ./gradlew :app:bundleRelease     # → app/build/outputs/bundle/release/app-release.aab
```

Raise `android.versionCode` in `app.config.ts` for every upload after the first:
Play refuses a bundle whose versionCode it has already seen.

This is the mobile counterpart of `server/src/config/productionSafety.js`. A
production app pointed at staging is silent: it installs, opens, and shows a
catalogue that looks real.

---

## 6. Push notifications

Implemented as the smallest clean extension of the existing notification
domain. Nothing about intent, templates, preferences, retry, leasing or UNKNOWN
handling changed — push became a third CHANNEL alongside IN_APP and EMAIL, and
inherited all of it.

### What was added

| Piece | Where |
|---|---|
| `NotificationDevice` model | `server/src/models/NotificationDevice.js` |
| `PUSH` channel | `NOTIFICATION_CHANNEL` |
| Provider contract + registry | `services/notification/push.contract.js`, `pushProviders/` |
| Expo provider (real) and mock (tests) | `pushProviders/expo.provider.js`, `mock.provider.js` |
| Device service | `services/notificationDevice.service.js` |
| Device endpoints | `POST`/`GET` `/notifications/devices`, `DELETE /notifications/devices/:deviceKey` |
| Delivery | `attemptPush()` inside the existing `notificationDelivery.service.js` |
| Migration | `018-notification-device-indexes` |

### The decisions worth knowing

**A device is its own collection, not an array on `User`.** A token moves
between accounts — a shared family phone, a shop tablet, a developer switching
logins — and the token string is the same each time. Unique on `token` makes
re-registration a **reassignment**, so the previous owner stops receiving
notifications on a handset they no longer hold. An array would have produced the
same token under two users and delivered to whoever was listed first. It also
has a lifecycle and is written on every launch, neither of which belongs inside
the hottest document in the system.

**Tokens are stored but never returned.** A push token is a capability: anyone
holding it can notify that handset. It is `select: false`, read in exactly one
place, and clients address their own registration through `deviceKey` — a keyed
HMAC — so a delete request carries nothing that could be used to send.

**Push is added to types by rule, not by hand.** 23 of 50 notification types
carry it, derived from category: ACCOUNT, ORDER, PAYMENT, B2B, DISPUTE, PAYOUT,
AFFILIATE. Deliberately excluded are CATALOG, SELLER, ADS and ADMIN_OPS — a
product approval can wait for the app to be opened, and paging somebody's
personal phone about a sweep failure is how push permission gets revoked.

**The payload is generic (Security Fix 2).** A push appears on a lock screen,
in a shade and on a paired watch — none of which the recipient controls who is
looking at. So it never carries the in-app title or body. The title is
`Marketplace` and the body a fixed, variable-free line per category
(`pushLockScreenText` in `constants/notifications.js`), e.g. "There is an update
to one of your orders. Open the app to see it." The data is `{ notificationId }`
and nothing else — no link, no order id. The Android channel stays `PRIVATE`.

**A tap is resolved by the server, as whoever is signed in.** The app sends the
id to `POST /customer/notifications/:id/read`, which answers only the
notification's recipient (404 to anybody else) and returns the link. Each tap is
claimed once by its OS identifier (`notificationTaps.ts`); the launch tap is read
once and cleared. A tap made while signed out waits, and is followed after sign-in
only if the server says it belongs to that account.

**A device is bound to the sign-in that registered it.** Each sign-in has a
`sessionId` that survives refresh rotation; the access token carries it as
`sid`, and `POST /devices` stores it on the device row. Delivery only uses
devices whose session is still live, and re-checks the recipient is not
suspended at send time.

| Event | Devices retired |
| --- | --- |
| Sign out on one phone (`/auth/logout`) | that phone only (its session) |
| Sign out everywhere, password change, password reset, admin suspend, admin revoke-sessions, role change, refresh-token reuse | all of the account's devices (`revokeRefreshSessions`) |
| Session expires or is refused, nobody told the server | not retired, but never delivered to (session not live) |
| Another account registers the same phone | row reassigned to the new account and session |

The app registers silently (permission already granted) on every sign-in,
sign-up and launch — not only from the notifications screen — and on sign-out
removes only its own `deviceKey`. A forced sign-out forgets the key locally and
clears the shade and badge.

**A partial batch is a success.** Three handsets where one token is dead means
the person was reached; retrying would re-notify the two that already received
it. The dead token is reported through `invalidTokens` and its device is
deactivated, so it is not retried for ever — a sender with many dead tokens gets
throttled, which degrades delivery for everybody.

**UNKNOWN is not retried.** Same rule email has followed since Phase L: if the
provider did not say whether the message went, retrying could double-send and
giving up could lose it. It stops and waits for a human.

**Criticality still wins.** ACCOUNT, PAYMENT and PAYOUT are non-suppressible on
every channel including push. A person who has muted everything is still told
that their payment failed.

**An unset push preference inherits the email one.** This is a product decision
and it was made deliberately, because the obvious alternative is a trap.

Push is a per-category switch like the other two, but every preference row that
exists today was written before push existed. If the new switch defaulted to
`true`, somebody who had gone into settings and turned ORDER email off would
start getting buzzed about orders the day they installed the app — the exact
thing they had asked to stop. They never consented to that. They consented to an
OS notification prompt, which is a different question, and a permission grant is
not a retraction of a preference.

So `push` and `pushEnabled` have **no schema default**. `undefined` means "no
choice made" and resolves to the email preference for that category; an explicit
`true` or `false` always wins. Someone who wants no email but does want push
gets exactly that, by saying so.

The owner view (`toOwnerJSON`) reports the *resolved* value rather than the
stored one, so the settings screen cannot render an unset field as an "on"
switch that behaves as off.

### Permissions the app refuses to ask for

`blockedPermissions` in `app.config.ts` emits `tools:node="remove"` for
`RECORD_AUDIO`, `CAMERA` and `SYSTEM_ALERT_WINDOW`. Verified against the
compiled artifacts rather than the config, because the two do not fully agree:

| Permission | Debug APK | Release manifest |
|---|---|---|
| `RECORD_AUDIO` | absent | absent |
| `CAMERA` | absent | absent |
| `SYSTEM_ALERT_WINDOW` | **present** | absent |

`SYSTEM_ALERT_WINDOW` survives into the debug build because
`react-android-0.86.3-debug` declares it for the developer overlay, and that
artifact is a debug-only dependency. It is stripped from release, which is the
build that reaches a store. Worth knowing before someone reads the debug
manifest and concludes the block does not work.

## 7. Building

```bash
cd mobile
npm install
npx expo start                # development

npx expo prebuild             # generate android/ and ios/ (gitignored)
npx expo run:android          # needs JDK 17 + Android SDK
npx expo run:ios              # needs macOS + Xcode
```

`android/` and `ios/` are **generated** and gitignored — this is Expo's
continuous-native-generation workflow. `app.config.ts` is the source of truth;
never edit the native projects by hand, because the next prebuild discards it.

---

## 8. Operator configuration still required

None of this can be invented, and all of it is credential or account material:

| What | Where |
|---|---|
| `EXPO_PUBLIC_API_URL` | Build environment. Must be HTTPS in production |
| `EXPO_PUBLIC_WEB_DOMAIN` | Enables universal links / app links |
| `EAS_PROJECT_ID` | Expo account. Left empty rather than invented |
| Apple Team ID, certificates, provisioning profiles | Apple Developer account |
| Play app signing key | Play Console |
| `apple-app-site-association` | Served from the web domain, for universal links |
| `assetlinks.json` | Served from the web domain, for verified app links |

The last two are what make `https://<domain>/product/<id>` open the app instead
of the browser, and what stop another app claiming those URLs.

---

## 9. Known limitations

- **Android and iOS binaries have not been compiled here.** This environment has
  no JDK, no Android SDK and no macOS/Xcode. The Android *native project*
  generates successfully (`expo prebuild`) with the correct bundle id,
  versionCode, deep-link scheme and permission set, but `./gradlew` cannot run.
  Reported as NOT RUN rather than passed.
- **Quotation composition and product creation are web-only, deliberately.** A
  quotation is a priced, per-line document with terms and a validity window, and
  a product listing needs images and specifications. Entering either on a phone
  invites mistakes that become orders at the wrong price. The mobile console
  shows what needs a response and drives the lifecycle; the document is composed
  where there is room to check it.
- **Payout requests are web-only.** A payout claims ledger entries and moves
  real money, with four separate mechanisms stopping it happening twice
  (Phase K). It is not a thumb-on-a-bus action.
- **Payment uses the mock provider's flow.** A live gateway's redirect/SDK
  handoff is provider-specific; the verify mutation is wired and the screen
  polls the server for the real verdict rather than simulating one.
