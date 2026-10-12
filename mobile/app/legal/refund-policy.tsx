import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME, legal } from '../../src/features/legal/config';
import { REFUND_POLICY_SECTIONS } from '../../src/features/legal/content/refundPolicy';

/**
 * REFUND & CANCELLATION POLICY — `pages/RefundPolicy.jsx`.
 *
 * A public screen: anybody may read it before they buy. The words are the
 * website's, held in `features/legal/content/refundPolicy.ts`.
 */
export default function RefundPolicy() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Refund & Cancellation Policy"
      description={`When an order on ${APP_NAME} can be cancelled, returned or refunded.`}
      lastUpdated={legal.refundPolicyLastUpdated}
      sections={REFUND_POLICY_SECTIONS}
      testID="legal-refund-policy"
    />
  );
}
