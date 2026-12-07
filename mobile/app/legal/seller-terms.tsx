import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME, legal } from '../../src/features/legal/config';
import { SELLER_TERMS_SECTIONS } from '../../src/features/legal/content/sellerTerms';

/**
 * Seller Terms — `pages/SellerTerms.jsx`.
 *
 * A public screen: it opens without an account. The words are the website's,
 * held in `features/legal/content/sellerTerms.ts`.
 */
export default function SellerTerms() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Seller Terms"
      description={`The terms for selling on ${APP_NAME}, at retail and at wholesale.`}
      lastUpdated={legal.sellerTermsLastUpdated}
      sections={SELLER_TERMS_SECTIONS}
      testID="legal-seller-terms"
    />
  );
}
