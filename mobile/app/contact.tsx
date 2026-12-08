import React from 'react';
import { Stack } from 'expo-router';
import { LegalDocument } from '../src/components/legal/LegalDocument';
import { APP_NAME } from '../src/features/legal/config';
import { CONTACT_SECTIONS } from '../src/features/legal/content/contact';
import { AskAiCallout } from '../src/features/assistant/AskAiButton';

/**
 * CONTACT US — `pages/Contact.jsx`.
 *
 * A public screen: where to take a question, signed in or not.
 *
 * THERE IS NO FORM, BECAUSE THERE IS NOWHERE TO SEND ONE. The server has no
 * contact or support endpoint, and a form that posts to nothing tells a
 * customer their message was received when it was not. So, as on the website,
 * this gives the contact details the business has supplied — the email opens
 * the mail app and the number opens the dialler — and, for the questions the
 * app can already answer, the place in the app that answers them.
 *
 * NOTHING IS INVENTED. A detail that has not been supplied is not printed, and
 * no response time is promised: nothing in the platform guarantees one.
 */
export default function Contact() {
  return (
    <>
      <Stack.Screen options={{ title: 'Contact Us' }} />
      <LegalDocument
        eyebrow="Help"
        title="Contact Us"
        description={`Where to take a question about ${APP_NAME}, an order or your account.`}
        intro="Use the support channels on this page for questions about the marketplace, an order, a delivery or your account. Where the platform already has a place for a request — an order’s page, a refund request, a dispute, the seller workspace — this page points you to it, because that is where it is handled."
        sections={CONTACT_SECTIONS}
        numbered={false}
        contents={false}
        aside={<AskAiCallout />}
        testID="contact"
      />
    </>
  );
}
