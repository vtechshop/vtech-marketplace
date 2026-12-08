import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal, whatsappUrl } from '@/config/legal';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { OperatorContact } from '@/components/legal/OperatorContact';
import { LegalPageLayout, List, P, Term } from '@/components/legal/LegalPageLayout';

/**
 * ==========================================================================
 *  DELETE YOUR ACCOUNT
 * ==========================================================================
 *
 * A public page — it must open for somebody who has already uninstalled the
 * app or forgotten their password — that says how to ask for an account to be
 * deleted, and what deletion does. App stores link to it.
 *
 * BY REQUEST. The server has no self-service deletion and no deletion-request
 * endpoint, so this page does not pretend to send anything: it opens the
 * reader's mail app with the request written out, to the support address.
 *
 * WHAT DELETION DOES is the owner's decision (5 December 2026): name, phone,
 * addresses and sign-in details are removed or anonymised; order, invoice and
 * payment records are kept as tax and legal retention requires. No time to
 * complete a request is promised, because none has been set.
 */

const SUBJECT = `Account deletion request — ${env.APP_NAME}`;
const BODY = [
  `Please delete my ${env.APP_NAME} account.`,
  '',
  'Email address registered on the account: ',
  'Phone number on the account (if any): ',
  '',
  'I understand that order, invoice and payment records are kept as tax and legal retention requires.',
].join('\n');

const mailto = legal.supportEmail
  ? `mailto:${legal.supportEmail}?subject=${encodeURIComponent(SUBJECT)}&body=${encodeURIComponent(BODY)}`
  : null;

const SECTIONS = [
  {
    id: 'how-to-request',
    title: 'How to Ask for Your Account to Be Deleted',
    body: (
      <>
        <P>
          {env.APP_NAME} does not yet have a button that deletes an account straight away.
          Deletion is done by our support team, on request:
        </P>
        <List>
          <li>
            Send the request <Term>from the email address registered on your account</Term>, so
            that we can tell the request comes from you. The button below opens your mail app with
            the request written out.
          </li>
          <li>
            If you can no longer use that email address, contact support by phone
            {whatsappUrl ? ' or WhatsApp' : ''}, and we will ask you to confirm the account is yours
            before deleting it.
          </li>
        </List>
        {mailto && (
          <div>
            <a
              href={mailto}
              className={buttonClassName({ variant: 'primary', className: 'no-underline' })}
              data-testid="account-deletion-email"
            >
              Email a deletion request
            </a>
          </div>
        )}
        <OperatorContact />
      </>
    ),
  },
  {
    id: 'what-is-deleted',
    title: 'What Is Deleted',
    body: (
      <>
        <P>When we act on your request:</P>
        <List>
          <li>your name, phone number and saved addresses are removed or anonymised;</li>
          <li>your sign-in details are removed, and the account can no longer be used to sign in;</li>
          <li>your cart and saved items are cleared.</li>
        </List>
      </>
    ),
  },
  {
    id: 'what-is-kept',
    title: 'What Is Kept',
    body: (
      <>
        <P>
          Records of orders, invoices, payments, refunds, payouts and disputes are kept, as
          applicable tax and other legal retention requirements require, and where they are needed
          to complete a transaction, resolve a dispute or prevent fraud. A copy of a delivery
          address held with an order stays with that order.
        </P>
        <P>
          Information that other people have already received — for example a message you sent to
          a seller — remains with them.
        </P>
      </>
    ),
  },
  {
    id: 'before-you-ask',
    title: 'Before You Ask',
    body: (
      <List>
        <li>
          Orders that are already confirmed are not cancelled by a deletion request; see the{' '}
          <Link to="/refund-policy">Refund &amp; Cancellation Policy</Link> for what can be
          cancelled.
        </li>
        <li>
          If you sell on {env.APP_NAME}, open orders, refunds due and amounts owed must be settled
          first; see the <Link to="/seller-terms">Seller Terms</Link>.
        </li>
        <li>
          How your information is handled is set out in the{' '}
          <Link to="/privacy">Privacy Policy</Link>.
        </li>
      </List>
    ),
  },
];

export function AccountDeletion() {
  return (
    <LegalPageLayout
      eyebrow="Privacy"
      title="Delete your account"
      description={`How to ask for your ${env.APP_NAME} account to be deleted, and what deletion does.`}
      sections={SECTIONS}
      contents={false}
      testId="account-deletion"
    />
  );
}

export default AccountDeletion;
