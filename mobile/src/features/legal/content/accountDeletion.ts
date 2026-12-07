import { APP_NAME, legal, whatsappUrl } from '../config';
import type { Block, LegalSection } from '../types';

/**
 * The text of `client/src/pages/AccountDeletion.jsx`, word for word.
 *
 * BY REQUEST. The server has no self-service deletion and no deletion-request
 * endpoint, so this does not pretend to send anything: the button opens the
 * reader's mail app with the request written out, to the support address —
 * the same subject and body as the website's.
 */
const SUBJECT = `Account deletion request — ${APP_NAME}`;
const BODY = [
  `Please delete my ${APP_NAME} account.`,
  '',
  'Email address registered on the account: ',
  'Phone number on the account (if any): ',
  '',
  'I understand that order, invoice and payment records are kept as tax and legal retention requires.',
].join('\n');

/** The mail link the button opens, or null when no support address is published. */
export const DELETION_MAILTO = legal.supportEmail
  ? `mailto:${legal.supportEmail}?subject=${encodeURIComponent(SUBJECT)}&body=${encodeURIComponent(BODY)}`
  : null;

const emailButton: Block[] = DELETION_MAILTO
  ? [{ button: 'Email a deletion request', url: DELETION_MAILTO, testID: 'account-deletion-email' }]
  : [];

export const ACCOUNT_DELETION_SECTIONS: LegalSection[] = [
  {
    id: 'how-to-request',
    title: "How to Ask for Your Account to Be Deleted",
    blocks: [
    { p: [`${APP_NAME} does not yet have a button that deletes an account straight away. Deletion is done by our support team, on request:`] },
    { list: [
      [`Send the request `, { b: `from the email address registered on your account` }, `, so that we can tell the request comes from you. The button below opens your mail app with the request written out.`],
      [`If you can no longer use that email address, contact support by phone${whatsappUrl ? ' or WhatsApp' : ''}, and we will ask you to confirm the account is yours before deleting it.`],
    ] },
    ...emailButton,
    { contact: 'full' as const },
    ],
  },
  {
    id: 'what-is-deleted',
    title: "What Is Deleted",
    blocks: [
    { p: [`When we act on your request:`] },
    { list: [
      [`your name, phone number and saved addresses are removed or anonymised;`],
      [`your sign-in details are removed, and the account can no longer be used to sign in;`],
      [`your cart and saved items are cleared.`],
    ] },
    ],
  },
  {
    id: 'what-is-kept',
    title: "What Is Kept",
    blocks: [
    { p: [`Records of orders, invoices, payments, refunds, payouts and disputes are kept, as applicable tax and other legal retention requirements require, and where they are needed to complete a transaction, resolve a dispute or prevent fraud. A copy of a delivery address held with an order stays with that order.`] },
    { p: [`Information that other people have already received — for example a message you sent to a seller — remains with them.`] },
    ],
  },
  {
    id: 'before-you-ask',
    title: "Before You Ask",
    blocks: [
    { list: [
      [`Orders that are already confirmed are not cancelled by a deletion request; see the `, { link: `Refund & Cancellation Policy`, to: '/refund-policy' }, ` for what can be cancelled.`],
      [`If you sell on ${APP_NAME}, open orders, refunds due and amounts owed must be settled first; see the `, { link: `Seller Terms`, to: '/seller-terms' }, `.`],
      [`How your information is handled is set out in the `, { link: `Privacy Policy`, to: '/privacy' }, `.`],
    ] },
    ],
  },
];
