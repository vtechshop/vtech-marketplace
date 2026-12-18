import { test, expect } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE SELLER'S DELIVERY PARTNER, FROM THE ORDERS PAGE
 * ==========================================================================
 *
 * One delivery partner per seller, set from the main Orders page and used for
 * every retail and wholesale order. This holds that:
 *   - "+ Add Delivery Partner" sits at the top right of the Orders page, on
 *     both the Wholesale and the Retail tab;
 *   - it opens the configuration, which saves a partner and shows its status;
 *   - once saved, the action becomes "Delivery Partner: <name>" with "Manage";
 *   - the secret typed in is not shown back;
 *   - Shiprocket asks for its real fields: API user, pickup location, parcel.
 *
 * NO REAL COURIER IS CALLED. Delhivery has no integration yet, so its test is
 * answered by the app itself. Shiprocket is live, so this spec only saves its
 * form and never presses "Test connection" for it — that would send these
 * made-up credentials to Shiprocket.
 */

test('the seller adds and changes a delivery partner from the Orders page', async ({ page, signIn }) => {
  await signIn('vendor');
  await page.goto('/vendor/b2b/orders');

  const heading = page.getByRole('heading', { level: 1, name: 'Wholesale orders' });
  await expect(heading).toBeVisible();

  // The seeded seller may already have one from an earlier run against the same stack.
  const add = page.getByTestId('add-delivery-partner');
  const summary = page.getByTestId('delivery-partner-summary');
  await expect(add.or(summary)).toBeVisible();

  // Top right of the page, level with the heading.
  const action = (await add.isVisible()) ? add : summary;
  const actionBox = await action.boundingBox();
  const headingBox = await heading.boundingBox();
  const header = await page.locator('header', { has: heading }).boundingBox();
  expect(actionBox.x + actionBox.width).toBeGreaterThan(header.x + header.width - 8);
  expect(actionBox.y).toBeLessThan(headingBox.y + headingBox.height);

  if (await add.isVisible()) await add.click();
  else await summary.getByRole('button', { name: 'Manage' }).click();

  const dialog = page.getByRole('dialog', { name: 'Delivery partner' });
  await expect(dialog).toBeVisible();

  // A partner without an integration yet: saved, and honest when tested.
  await dialog.getByLabel('Delivery partner').selectOption('DELHIVERY');
  await expect(dialog.getByTestId('delivery-partner-unavailable')).toContainText('not available yet');
  await dialog.getByLabel('API token').fill('E2E-secret-123');
  await dialog.getByLabel('Registered pickup location name').fill('Main store');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog.getByTestId('delivery-partner-status')).toContainText('Not connected');
  await expect(dialog.getByLabel('API token')).toHaveValue('');
  await expect(dialog).not.toContainText('E2E-secret-123');

  await dialog.getByRole('button', { name: 'Test connection' }).click();
  await expect(dialog.getByTestId('delivery-partner-status')).toContainText('Connection failed');
  await expect(dialog).toContainText('not available yet');

  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(summary).toContainText('Delivery Partner: Delhivery');

  // Change it later: Shiprocket, with the fields its API actually needs.
  await summary.getByRole('button', { name: 'Manage' }).click();
  await dialog.getByLabel('Delivery partner').selectOption('SHIPROCKET');
  await expect(dialog.getByTestId('shiprocket-help')).toContainText('API user');
  await expect(dialog.getByTestId('delivery-partner-unavailable')).toHaveCount(0);
  await dialog.getByLabel('API user email').fill('api-user@e2e.example');
  await dialog.getByLabel('API user password').fill('E2E-shiprocket-pass');
  await dialog.getByLabel(/Pickup location name/).fill('Warehouse A');
  await dialog.getByLabel('Default package length (cm)').fill('20');
  await dialog.getByLabel('Default package breadth (cm)').fill('15');
  await dialog.getByLabel('Default package height (cm)').fill('10');
  await dialog.getByLabel('Default package weight (kg)').fill('1.5');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog.getByTestId('delivery-partner-status')).toContainText('Not connected');
  await expect(dialog).not.toContainText('E2E-shiprocket-pass');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(summary).toContainText('Delivery Partner: Shiprocket');

  // The same, seller-wide, on the Retail tab.
  await page.getByRole('tab', { name: 'Retail' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Retail orders' })).toBeVisible();
  await expect(summary).toContainText('Delivery Partner: Shiprocket');
  await expect(summary.getByRole('button', { name: 'Manage' })).toBeVisible();
});
