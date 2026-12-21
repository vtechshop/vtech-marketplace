import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import env from '@/config/env';
import { legal, hasContactDetails, whatsappUrl } from '@/config/legal';
import { useAssistantLauncher } from '@/features/assistant/assistantContext';
import { SparkIcon } from '@/features/assistant/AssistantPanel';

/**
 * ==========================================================================
 *  CONTACT US
 * ==========================================================================
 *
 * A public page: where to take a question, signed in or not.
 *
 * THERE IS NO FORM, BECAUSE THERE IS NOWHERE TO SEND ONE. The server has no
 * contact or support endpoint, and a form that posts to nothing tells a
 * customer their message was received when it was not. So this page gives the
 * contact details the business has supplied, and — for the questions the
 * application can already answer — the place in the application that answers
 * them: the order page, the refund request, the dispute, the seller workspace.
 *
 * NOTHING IS INVENTED. The name, address, GSTIN, email, phone, WhatsApp and
 * hours come from `config/legal.js` — VTech's published details, which
 * operate Khirana Mart (`config/business.js`). One that is missing is simply not printed: no empty
 * label, no placeholder. With none of them supplied the page says so plainly,
 * and is still useful, because the in-application routes do not depend on them.
 *
 * No response time is promised: nothing in the platform guarantees one.
 */

/** "the operator" until the business gives its name. */
const OPERATOR = legal.entityName ?? `the operator of ${env.APP_NAME}`;

const P = ({ children }) => <p className="text-[0.9375rem] leading-relaxed text-ink-soft">{children}</p>;

const List = ({ children }) => (
  <ul className="flex list-disc flex-col gap-2 pl-5 text-[0.9375rem] leading-relaxed text-ink-soft marker:text-muted">
    {children}
  </ul>
);

const Term = ({ children }) => <strong className="font-semibold text-ink">{children}</strong>;

/** One supplied contact detail: what it is, and the detail itself. */
function Detail({ label, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border-subtle bg-surface-muted px-4 py-3">
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-[0.9375rem] font-semibold text-ink">{children}</dd>
    </div>
  );
}

/** Said wherever a contact detail would be, when the business has supplied none. */
const NotPublished = () => (
  <p
    role="note"
    className="rounded-lg border border-border-subtle bg-surface-muted px-4 py-3 text-[0.9375rem] leading-relaxed text-ink-soft"
  >
    A support email address and phone number have not been published yet. They will appear here
    once {OPERATOR} has provided them.
  </p>
);

/** The sections, in the order they are read. `id` is the anchor. */
const SECTIONS = [
  {
    id: 'support',
    title: 'Customer Support',
    body: (
      <>
        {legal.supportEmail || legal.supportPhone ? (
          <>
            <P>For a question about the marketplace, an order or your account, you can reach us at:</P>
            <dl className="grid gap-3 sm:grid-cols-2">
              {legal.supportEmail && (
                <Detail label="Email">
                  <a href={`mailto:${legal.supportEmail}`}>{legal.supportEmail}</a>
                </Detail>
              )}
              {legal.supportPhone && (
                <Detail label="Phone">
                  <a href={`tel:${legal.supportPhone.replace(/[^\d+]/g, '')}`}>{legal.supportPhone}</a>
                </Detail>
              )}
              {whatsappUrl && (
                <Detail label="WhatsApp">
                  <a href={whatsappUrl} target="_blank" rel="noopener noreferrer">
                    {legal.supportPhone ?? `+${legal.whatsappNumber}`}
                  </a>
                </Detail>
              )}
              {legal.supportHours && <Detail label="Support hours">{legal.supportHours}</Detail>}
            </dl>
          </>
        ) : (
          <NotPublished />
        )}
        {(legal.entityName || legal.address) && (
          <address className="flex flex-col gap-1 text-[0.9375rem] not-italic leading-relaxed text-ink-soft">
            {legal.entityName && (
              <span className="font-semibold text-ink">
                {legal.entityName}
                {legal.entityName !== env.APP_NAME && (
                  <span className="font-normal text-ink-soft"> — operator of {env.APP_NAME}</span>
                )}
              </span>
            )}
            {legal.address && <span>{legal.address}</span>}
            {legal.gstin && <span>GSTIN: {legal.gstin}</span>}
          </address>
        )}
        <P>
          Support covers retail orders and wholesale requests, quotations, orders and disputes
          alike. Many questions can be answered straight from your account, without waiting for a
          reply. The sections below say where.
        </P>
      </>
    ),
  },
  {
    id: 'orders',
    title: 'Order & Delivery Help',
    body: (
      <>
        <P>
          The status of an order, its shipments and its payment are shown on the order&rsquo;s
          page, under <Link to="/orders">Your orders</Link> once you are signed in. Please check
          there first.
        </P>
        <P>If you contact us about an order, include:</P>
        <List>
          <li>the order number;</li>
          <li>the email address or phone number registered on your account;</li>
          <li>what the problem is — for example a late delivery, a wrong or damaged item, or a payment question.</li>
        </List>
        <P>
          Please do not send your password or your card, bank or UPI details. They are not needed
          to help with an order.
        </P>
      </>
    ),
  },
  {
    id: 'returns-refunds',
    title: 'Returns, Refunds & Cancellations',
    body: (
      <>
        <P>
          Whether an order can be cancelled follows the{' '}
          <Link to="/cancellation-policy">Cancellation Policy</Link>; returns and replacements
          follow the <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>;
          and refunds follow the <Link to="/refund-policy">Refund Policy</Link> — together with
          the return terms shown on each product&rsquo;s page and the stage the order has reached.
        </P>
        <P>
          An order that can still be cancelled shows a Cancel button on its page. For a retail
          order that can no longer be cancelled, or to ask about returning a product,{' '}
          {hasContactDetails
            ? 'use the support contact above with your order number.'
            : 'a support contact is needed; it will be shown at the top of this page once it has been published.'}
        </P>
      </>
    ),
  },
  {
    id: 'b2b',
    title: 'B2B / Wholesale Support',
    body: (
      <>
        <P>
          Wholesale orders are handled between the business buyer and the seller, on the platform
          itself:
        </P>
        <List>
          <li>
            <Term>Questions about a request or quotation</Term> — message the seller from the
            request, under <Link to="/b2b/rfqs">RFQs &amp; quotations</Link>.
          </li>
          <li>
            <Term>Cancelling or requesting a refund</Term> — from the order&rsquo;s page, under{' '}
            <Link to="/b2b/orders">Wholesale orders</Link>, while that option is shown.
          </li>
          <li>
            <Term>A problem with a shipped or delivered order</Term> — open a dispute from the
            order. The seller can respond, and the platform&rsquo;s administrators decide it. Your
            disputes are listed under <Link to="/b2b/disputes">Disputes</Link>.
          </li>
        </List>
        <P>These pages need a business-buyer account.</P>
      </>
    ),
  },
  {
    id: 'sellers',
    title: 'Seller / Vendor Support',
    body: (
      <>
        <P>
          Sellers manage their business from the <Link to="/vendor">seller workspace</Link>, and
          most questions are answered there:
        </P>
        <List>
          <li>
            <Term>Applications and documents</Term> — the outcome of a seller application or a
            verification review, with any changes asked for, is shown in the workspace.
          </li>
          <li>
            <Term>Listings</Term> — a product that is under review, approved or rejected shows its
            status in your product list.
          </li>
          <li>
            <Term>Orders, quotations and disputes</Term> — each is answered from its own page in
            the workspace.
          </li>
          <li>
            <Term>Earnings and payouts</Term> — shown under payments in the workspace.
          </li>
        </List>
        <P>
          Decisions made by the platform are also sent to you as notifications. To apply to sell,
          sign in and open the seller workspace.
        </P>
      </>
    ),
  },
  {
    id: 'privacy-requests',
    title: 'Privacy Requests',
    body: (
      <>
        <P>
          How your personal information is handled is set out in the{' '}
          <Link to="/privacy">Privacy Policy</Link>. You can correct your name, phone number and
          addresses, and change your notification settings, from your account at any time.
        </P>
        {hasContactDetails ? (
          <P>
            For any other request about your personal information, use the support contact above,
            and tell us the email address registered on your account. To ask for your account to
            be deleted, follow the steps on the{' '}
            <Link to="/account-deletion">Delete your account</Link> page.
          </P>
        ) : (
          <P>
            Other requests about your personal information, including a request to delete your
            account, need a contact address. One has not been published yet; this page will show
            it once {OPERATOR} has provided it.
          </P>
        )}
      </>
    ),
  },
  {
    id: 'legal',
    title: 'Legal Information',
    body: (
      <>
        <P>The documents that govern the use of {env.APP_NAME}:</P>
        <List>
          <li>
            <Link to="/terms">Terms &amp; Conditions</Link>
          </li>
          <li>
            <Link to="/privacy">Privacy Policy</Link>
          </li>
          <li>
            <Link to="/return-replacement-policy">Return &amp; Replacement Policy</Link>
          </li>
          <li>
            <Link to="/refund-policy">Refund Policy</Link>
          </li>
          <li>
            <Link to="/cancellation-policy">Cancellation Policy</Link>
          </li>
          <li>
            <Link to="/shipping-policy">Shipping &amp; Delivery Policy</Link>
          </li>
          <li>
            <Link to="/seller-terms">Seller Terms</Link>
          </li>
          <li>
            <Link to="/account-deletion">Delete your account</Link>
          </li>
          <li>
            <Link to="/about">About {env.APP_NAME}</Link>
          </li>
        </List>
      </>
    ),
  },
];

/**
 * "Ask AI", for a signed-in shopper: answers straight away about products,
 * their orders and the policies, any time. Not one of the sections — they are
 * the published page the app copies word for word — but a door beside them.
 */
function AskAiCallout() {
  const { canAsk, open } = useAssistantLauncher();
  if (!canAsk) return null;
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-brand-300 bg-brand-50 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-col gap-1">
        <p className="flex items-center gap-2 font-semibold text-ink">
          <SparkIcon className="size-5 text-brand-600" />
          Ask AI
        </p>
        <p className="text-sm text-ink-soft">
          Instant answers about products, your orders, delivery and refunds. AI answers may not
          always be correct.
        </p>
      </div>
      <button
        type="button"
        onClick={open}
        className="shrink-0 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700"
        data-testid="contact-ask-ai"
      >
        Ask AI
      </button>
    </div>
  );
}

export function Contact() {
  useDocumentTitle('Contact Us');

  return (
    <Container>
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <PageHeader
          eyebrow="Help"
          title="Contact Us"
          description={`Where to take a question about ${env.APP_NAME}, an order or your account.`}
        />

        <p className="text-[0.9375rem] leading-relaxed text-ink-soft">
          Use the support channels on this page for questions about the marketplace, an order, a
          delivery or your account. Where the platform already has a place for a request — an
          order&rsquo;s page, a refund request, a dispute, the seller workspace — this page points
          you to it, because that is where it is handled.
        </p>

        <AskAiCallout />

        <Card>
          <article className="flex flex-col divide-y divide-border-subtle">
            {SECTIONS.map((section) => (
              <section
                key={section.id}
                id={section.id}
                aria-labelledby={`${section.id}-heading`}
                className="flex scroll-mt-32 flex-col gap-3 px-5 py-6 sm:px-6"
              >
                <h2
                  id={`${section.id}-heading`}
                  className="text-lg font-semibold leading-snug tracking-tight text-ink sm:text-xl"
                >
                  {section.title}
                </h2>
                {section.body}
              </section>
            ))}
          </article>
        </Card>

        <p className="text-sm text-muted">
          <Link to="/">Back to the storefront</Link>
        </p>
      </div>
    </Container>
  );
}

export default Contact;
