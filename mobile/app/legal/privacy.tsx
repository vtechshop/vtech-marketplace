import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME, legal } from '../../src/features/legal/config';
import { PRIVACY_SECTIONS } from '../../src/features/legal/content/privacy';

/**
 * PRIVACY POLICY — `pages/Privacy.jsx`.
 *
 * A public screen: anybody may read it before they have an account. The words
 * are the website's, held in `features/legal/content/privacy.ts`.
 */
export default function Privacy() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Privacy Policy"
      description={`What personal information ${APP_NAME} handles, and why.`}
      lastUpdated={legal.privacyLastUpdated}
      sections={PRIVACY_SECTIONS}
      testID="legal-privacy"
    />
  );
}
