import { expect } from '@playwright/test';
import { BUSINESS } from '../../src/config/business.js';

/**
 * What every legal page prints about who runs the marketplace, checked one way.
 *
 * The values are VTech's published details (`src/config/business.js`), which
 * the pages read; a page that drifts from them fails here.
 */

export { BUSINESS };

/** "+91 99445 56683" → "+919944556683", as the page dials it. */
export const DIALLED = BUSINESS.supportPhone.replace(/[^\d+]/g, '');

/** The `<address>` block a page prints (`components/legal/OperatorContact.jsx`). */
export async function expectOperatorContact(scope) {
  const contact = scope.getByTestId('operator-contact');
  await expect(contact).toContainText(BUSINESS.operatorName);
  await expect(contact).toContainText(BUSINESS.address);
  await expect(contact).toContainText(`GSTIN: ${BUSINESS.gstin}`);
  await expect(contact).toContainText(`Support hours: ${BUSINESS.supportHours}`);
  await expect(contact.locator(`a[href="mailto:${BUSINESS.supportEmail}"]`)).toBeVisible();
  await expect(contact.locator(`a[href="tel:${DIALLED}"]`)).toBeVisible();
  await expect(contact.locator(`a[href="https://wa.me/${BUSINESS.whatsappNumber}"]`)).toBeVisible();
}

/** Nothing invented: no placeholder, and no entity type, registration or officer it was not given. */
export function expectNothingInvented(text) {
  expect(text).not.toMatch(/\[[^\]]*\]|lorem|TODO|TBD|example\.com|xxx/i);
  expect(text).not.toMatch(/\bCIN\b|Pvt\.? Ltd|Private Limited|\bLLP\b|grievance officer/i);
}
