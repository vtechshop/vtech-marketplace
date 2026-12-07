import React from 'react';
import { LegalDocument } from '../../src/components/legal/LegalDocument';
import { APP_NAME } from '../../src/features/legal/config';
import { ACCOUNT_DELETION_SECTIONS } from '../../src/features/legal/content/accountDeletion';

/**
 * Delete your account — `pages/AccountDeletion.jsx`.
 *
 * A public screen: it opens without an account. The words are the website's,
 * held in `features/legal/content/accountDeletion.ts`.
 */
export default function AccountDeletion() {
  return (
    <LegalDocument
      eyebrow="Privacy"
      title="Delete your account"
      description={`How to ask for your ${APP_NAME} account to be deleted, and what deletion does.`}
      sections={ACCOUNT_DELETION_SECTIONS}
      contents={false}
      testID="legal-account-deletion"
    />
  );
}
