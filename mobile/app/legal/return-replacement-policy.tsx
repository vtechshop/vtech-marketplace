import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME, legal } from '../../src/features/legal/config';
import { RETURN_REPLACEMENT_SECTIONS } from '../../src/features/legal/content/returnReplacementPolicy';

/**
 * RETURN & REPLACEMENT POLICY — `pages/ReturnReplacementPolicy.jsx`.
 *
 * A public screen: anybody may read it before they buy. The words are the
 * website's, held in `features/legal/content/returnReplacementPolicy.ts`.
 */
export default function ReturnReplacementPolicy() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Return & Replacement Policy"
      description={`How to ask for a replacement of a retail product on ${APP_NAME}, and how returns work.`}
      lastUpdated={legal.returnReplacementPolicyLastUpdated}
      sections={RETURN_REPLACEMENT_SECTIONS}
      testID="legal-return-replacement-policy"
    />
  );
}
