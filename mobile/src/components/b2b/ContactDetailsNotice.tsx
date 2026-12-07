import React from 'react';
import { View } from 'react-native';
import { AppText, colors, spacing } from '../../ui';
import type { ApiError } from '../../api/client';

/**
 * Buyer contact details in negotiation text (Security Fix 5) — the phone's
 * `features/b2b/ContactDetailsNotice.jsx`, with the same words.
 *
 * The server refuses an email address or phone number in a buyer's RFQ,
 * answer, counter-offer, rejection reason or pre-order message with 422
 * `CONTACT_DETAILS_NOT_ALLOWED`; this is the warning above the text box and the
 * server's per-field reasons when it says no.
 */

export const CONTACT_DETAILS_CODE = 'CONTACT_DETAILS_NOT_ALLOWED';

export const CONTACT_DETAILS_WARNING =
  "Don't include your email address or phone number. Suppliers see your business requirements, not who you are. You can share delivery contact details once the order is confirmed.";

export function ContactDetailsNotice({ testID = 'contact-details-warning' }: { testID?: string }) {
  return (
    <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }} testID={testID}>
      {CONTACT_DETAILS_WARNING}
    </AppText>
  );
}

/** The server's reasons, one per field: each names the text it matched. */
export function ContactDetailsErrors({ error }: { error: ApiError | null | undefined }) {
  if (error?.code !== CONTACT_DETAILS_CODE || !error.fieldErrors?.length) return null;
  return (
    <View testID="contact-details-errors" style={{ marginTop: spacing.xs }}>
      {error.fieldErrors.map((item) => (
        <AppText key={`${item.field}:${item.message}`} variant="caption" color={colors.danger}>
          {`• ${item.message}`}
        </AppText>
      ))}
    </View>
  );
}

export default ContactDetailsNotice;
