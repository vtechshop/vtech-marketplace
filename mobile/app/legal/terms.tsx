import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME, legal } from '../../src/features/legal/config';
import { TERMS_SECTIONS } from '../../src/features/legal/content/terms';

/**
 * TERMS & CONDITIONS — `pages/Terms.jsx`.
 *
 * A public screen: anybody may read the terms before they have an account. The
 * words are the website's, held in `features/legal/content/terms.ts`.
 */
export default function Terms() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Terms & Conditions"
      description={`The rules for buying, selling and promoting on ${APP_NAME}.`}
      lastUpdated={legal.termsLastUpdated}
      sections={TERMS_SECTIONS}
      testID="legal-terms"
    />
  );
}
