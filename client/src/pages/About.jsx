import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal } from '@/config/legal';
import { OperatorContact } from '@/components/legal/OperatorContact';
import { LegalPageLayout, List, P, Term } from '@/components/legal/LegalPageLayout';

/**
 * ==========================================================================
 *  ABOUT KHIRANA MART
 * ==========================================================================
 *
 * What the marketplace is, and who operates it. Khirana Mart is the brand;
 * VTech, in Coimbatore, is the business behind it (`config/business.js`).
 *
 * Only what is true of the platform is said: no founding story, no customer or
 * seller counts, no ratings, no guarantees — nothing this page cannot back up.
 */

const SECTIONS = [
  {
    id: 'what-it-is',
    title: `What ${env.APP_NAME} Is`,
    body: (
      <>
        <P>
          {env.APP_NAME} is an online marketplace. Independent sellers list their products on it,
          and buyers purchase them in two ways:
        </P>
        <List>
          <li>
            <Term>Retail</Term> — individual buyers order products at the prices shown, and pay
            online or, where it is offered, by cash on delivery.
          </li>
          <li>
            <Term>Wholesale</Term> — business buyers send a request for quotation, negotiate with
            the seller, and order on the terms of the quotation they accept.
          </li>
        </List>
        <P>
          Every seller applies and is reviewed before they can sell, and every listing is reviewed
          before buyers can see it. Each seller sells and delivers their own products.
        </P>
      </>
    ),
  },
  {
    id: 'who-operates-it',
    title: 'Who Operates It',
    body: (
      <>
        <P>
          {legal.entityName
            ? `${env.APP_NAME} is operated by ${legal.entityName}. Its details are below.`
            : `${env.APP_NAME} is operated by the business named in its Terms & Conditions.`}
        </P>
        <OperatorContact />
      </>
    ),
  },
  {
    id: 'policies',
    title: 'Policies',
    body: (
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
          <Link to="/contact">Contact Us</Link>
        </li>
      </List>
    ),
  },
];

export function About() {
  return (
    <LegalPageLayout
      eyebrow="About"
      title={`About ${env.APP_NAME}`}
      description={`The marketplace, and the business behind it.`}
      sections={SECTIONS}
      numbered={false}
      contents={false}
      testId="about"
    />
  );
}

export default About;
