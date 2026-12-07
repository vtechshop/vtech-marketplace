# EAS build profiles — notes

EAS validates `eas.json` against a strict schema and rejects comment keys, so
the notes that used to live inside it as `"//"` entries are kept here, verbatim.

## eas.json (top level)

```text
EAS BUILD PROFILES  (Phase P C15)


 Three profiles matching the three app variants in app.config.ts. Each
 sets EXPO_PUBLIC_APP_ENV, which is what drives the bundle identifier, the
 deep-link scheme and the display name — so development, staging and
 production can sit side by side on one device.

 NO CREDENTIALS ARE DECLARED HERE, DELIBERATELY.

 No Apple Team ID, no ascAppId, no signing certificate, no provisioning
 profile, no Play service-account key. Inventing any of them produces a
 build that fails at submit time with a message about somebody else's
 account, which is a worse outcome than an honest gap. EAS prompts for
 them on first build and stores them against the Expo account.

 EXPO_PUBLIC_API_URL is intentionally absent from the production profile:
 app.config.ts FAILS THE BUILD without it, which is the point. Supply it
 as an EAS environment variable or an inline env when building, so a
 production binary can never be produced pointing at localhost.
```

## build.preview

```text
Staging. An installable build for testers, not a store submission.
```

## build.production

```text
EXPO_PUBLIC_API_URL must be supplied at build time. app.config.ts
refuses to build without it, and refuses a non-HTTPS or loopback
value — a production app pointed at staging is silent, and is
discovered by users rather than by CI.
```

## submit.production

```text
Store submission needs operator credentials that cannot be invented:

  iOS      Apple Team ID, App Store Connect app id, and an API key or
           an Apple ID with an app-specific password.
  Android  a Google Play service-account JSON with the Android
           Publisher role.

EAS prompts for these on the first submit and stores them against the
Expo account. They are deliberately not in this file: a repository is
the wrong place for a signing credential, and a placeholder here would
fail confusingly rather than prompt.
```
