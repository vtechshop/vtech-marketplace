import fs from 'fs';
import path from 'path';
import { APP_NAME, legal, whatsappUrl } from '../src/features/legal/config';
import type { Block, LegalSection, Run } from '../src/features/legal/types';
import { REFUND_POLICY_SECTIONS } from '../src/features/legal/content/refundPolicy';
import { SHIPPING_SECTIONS } from '../src/features/legal/content/shippingPolicy';
import { TERMS_SECTIONS } from '../src/features/legal/content/terms';
import { PRIVACY_SECTIONS } from '../src/features/legal/content/privacy';
import { CONTACT_SECTIONS } from '../src/features/legal/content/contact';
import { ABOUT_SECTIONS } from '../src/features/legal/content/about';
import { ACCOUNT_DELETION_SECTIONS } from '../src/features/legal/content/accountDeletion';
import { SELLER_TERMS_SECTIONS } from '../src/features/legal/content/sellerTerms';

/**
 * ==========================================================================
 *  WHAT "ASK AI" KNOWS ABOUT THE POLICIES — the published words, and no others
 * ==========================================================================
 *
 * The assistant answers policy questions from the server's copy of the
 * published pages (`server/src/services/assistant/policyText.generated.js`).
 * That copy is GENERATED from the very content the app and the website show,
 * by this file, so the assistant can never be working from a different — or
 * an invented — version of a rule.
 *
 * Change a policy and this test fails until the server's copy is regenerated:
 *
 *     UPDATE_ASSISTANT_POLICIES=1 npx jest __tests__/assistantPolicyText
 */

const GENERATED = path.resolve(__dirname, '../../server/src/services/assistant/policyText.generated.js');

const POLICIES: Record<string, { title: string; url: string; sections: LegalSection[] }> = {
  refund: { title: 'Refund & Cancellation Policy', url: '/refund-policy', sections: REFUND_POLICY_SECTIONS },
  shipping: { title: 'Shipping & Delivery Policy', url: '/shipping-policy', sections: SHIPPING_SECTIONS },
  terms: { title: 'Terms & Conditions', url: '/terms', sections: TERMS_SECTIONS },
  privacy: { title: 'Privacy Policy', url: '/privacy', sections: PRIVACY_SECTIONS },
  contact: { title: 'Contact Us', url: '/contact', sections: CONTACT_SECTIONS },
  about: { title: `About ${APP_NAME}`, url: '/about', sections: ABOUT_SECTIONS },
  accountDeletion: { title: 'Account Deletion', url: '/account-deletion', sections: ACCOUNT_DELETION_SECTIONS },
  sellerTerms: { title: 'Seller Terms', url: '/seller-terms', sections: SELLER_TERMS_SECTIONS },
};

const runText = (run: Run) => (typeof run === 'string' ? run : 'b' in run ? run.b : run.link);
const runsText = (runs: Run[]) => runs.map(runText).join('');

/** The operator's details, as the pages print them from the same config. */
function contactText(kind: 'full' | 'entity' | 'channels'): string {
  const lines: string[] = [];
  if (kind !== 'channels') {
    if (legal.entityName) lines.push(legal.entityName);
    if (legal.address) lines.push(legal.address);
  }
  if (kind !== 'entity') {
    if (legal.supportEmail) lines.push(`Email: ${legal.supportEmail}`);
    if (legal.supportPhone) lines.push(`Phone: ${legal.supportPhone}`);
    if (kind === 'channels' && whatsappUrl) lines.push(`WhatsApp: ${whatsappUrl}`);
    if (kind === 'channels' && legal.supportHours) lines.push(`Support hours: ${legal.supportHours}`);
  }
  return lines.join('\n');
}

function blockText(block: Block): string {
  if ('p' in block) return runsText(block.p);
  if ('list' in block) return block.list.map((item) => `- ${runsText(item)}`).join('\n');
  if ('note' in block) return `Note: ${runsText(block.note)}`;
  if ('contact' in block) return contactText(block.contact);
  return `${block.button}: ${block.url}`;
}

function policyText(sections: LegalSection[]): string {
  return sections
    .map((section) => [`## ${section.title}`, ...section.blocks.map(blockText).filter(Boolean)].join('\n\n'))
    .join('\n\n');
}

function generated(): string {
  const entries = Object.entries(POLICIES).map(
    ([key, policy]) =>
      `  ${key}: Object.freeze({\n    title: ${JSON.stringify(policy.title)},\n    url: ${JSON.stringify(policy.url)},\n    text: ${JSON.stringify(policyText(policy.sections))},\n  }),`,
  );
  return [
    '/**',
    ' * GENERATED from the published policy pages by',
    ' * `mobile/__tests__/assistantPolicyText.test.ts`. Do not edit by hand: change',
    ' * the page, then run `UPDATE_ASSISTANT_POLICIES=1 npx jest __tests__/assistantPolicyText`',
    ' * in `mobile/`. The test fails while this copy and the pages disagree.',
    ' *',
    ' * The text "Ask AI" answers policy questions from — word for word what the',
    ' * website and the app publish.',
    ' */',
    'export const POLICY_TEXT = Object.freeze({',
    ...entries,
    '});',
    '',
    'export default POLICY_TEXT;',
    '',
  ].join('\n');
}

describe("the assistant's copy of the policies", () => {
  it('is word for word what the website and the app publish', () => {
    const expected = generated();
    if (process.env.UPDATE_ASSISTANT_POLICIES === '1') fs.writeFileSync(GENERATED, expected, 'utf8');

    expect(fs.existsSync(GENERATED)).toBe(true);
    expect(fs.readFileSync(GENERATED, 'utf8')).toBe(expected);
  });

  it('includes every published policy, each with its page', () => {
    for (const policy of Object.values(POLICIES)) {
      expect(policy.sections.length).toBeGreaterThan(0);
      expect(policy.url.startsWith('/')).toBe(true);
    }
    expect(Object.keys(POLICIES)).toEqual([
      'refund',
      'shipping',
      'terms',
      'privacy',
      'contact',
      'about',
      'accountDeletion',
      'sellerTerms',
    ]);
  });
});
