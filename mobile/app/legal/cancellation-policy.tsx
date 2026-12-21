import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME, legal } from '../../src/features/legal/config';
import { CANCELLATION_SECTIONS } from '../../src/features/legal/content/cancellationPolicy';

/**
 * CANCELLATION POLICY — `pages/CancellationPolicy.jsx`.
 *
 * A public screen: anybody may read it before they buy. The words are the
 * website's, held in `features/legal/content/cancellationPolicy.ts`.
 */
export default function CancellationPolicy() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Cancellation Policy"
      description={`When an order on ${APP_NAME} can be cancelled, and by whom.`}
      lastUpdated={legal.cancellationPolicyLastUpdated}
      sections={CANCELLATION_SECTIONS}
      testID="legal-cancellation-policy"
    />
  );
}
