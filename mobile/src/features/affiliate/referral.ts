import * as Linking from 'expo-linking';

/**
 * The referral code carried by a link that opened the app, if there is one.
 *
 * The website reads `?ref=CODE` from the address it was opened at
 * (`features/affiliate/ReferralCapture.jsx`); this reads the same parameter
 * from the link the phone handed to the app — `marketplace://?ref=CODE`, or the
 * storefront's own `https://…/?ref=CODE` where the app is registered for that
 * domain. Any path: a referral can land on a product as easily as on the home
 * screen.
 *
 * The shape is the server's (`affiliate.validation.js`: 4 to 16 letters and
 * digits, upper-cased). Something that cannot be a code is dropped here rather
 * than sent to be refused. A code that passes is still only a hint — whether it
 * is real, active and not the caller's own is decided by the server.
 */
const REFERRAL_CODE = /^[A-Za-z0-9]{4,16}$/;

export function referralCodeFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;

  let value: unknown;
  try {
    value = Linking.parse(url).queryParams?.ref;
  } catch {
    // A link the parser cannot read carries no referral this app can use.
    return null;
  }

  const code = (Array.isArray(value) ? value[0] : value) as unknown;
  if (typeof code !== 'string') return null;

  const trimmed = code.trim();
  return REFERRAL_CODE.test(trimmed) ? trimmed.toUpperCase() : null;
}
