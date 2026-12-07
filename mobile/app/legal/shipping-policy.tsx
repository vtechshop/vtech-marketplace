import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME, legal } from '../../src/features/legal/config';
import { SHIPPING_SECTIONS } from '../../src/features/legal/content/shippingPolicy';

/**
 * Shipping & Delivery Policy — `pages/ShippingPolicy.jsx`.
 *
 * A public screen: it opens without an account. The words are the website's,
 * held in `features/legal/content/shippingPolicy.ts`.
 */
export default function ShippingPolicy() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Shipping & Delivery Policy"
      description={`How delivery works for retail and wholesale orders on ${APP_NAME}.`}
      lastUpdated={legal.shippingPolicyLastUpdated}
      sections={SHIPPING_SECTIONS}
      testID="legal-shipping-policy"
    />
  );
}
