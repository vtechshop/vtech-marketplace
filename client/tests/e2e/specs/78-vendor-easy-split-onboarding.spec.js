import { test, expect } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  CASHFREE EASY SPLIT REGISTRATION, INSIDE "GET PAID"
 * ==========================================================================
 *
 * The e2e stack runs on the mock payment provider, so the API's development
 * stand-in plays Cashfree: a submitted vendor is PENDING, and ACTIVE on the
 * next status check. These journeys prove the seller's side of it:
 *   - the section sits inside "Get paid", explains that Cashfree verification
 *     comes first, and starts at "Not submitted";
 *   - the form checks the two account numbers and the IFSC before sending;
 *   - after sending, only the masked account is shown — the full number is
 *     nowhere on the page;
 *   - Refresh moves it to "Verified", and that survives a reload;
 *   - a refusal from the server is shown, and nothing is half-saved.
 *
 * vendorB is used so the main vendor's state is left for other specs.
 */

const uniqueAccount = () => `${Date.now()}`.slice(-10) + String(Math.floor(Math.random() * 90) + 10);

test('a seller registers with Cashfree from "Get paid", sees only the masked account, and is verified', async ({ page, signIn }) => {
  await signIn('vendorB');
  await page.goto('/vendor/settlements');

  const getPaid = page.getByTestId('get-paid');
  const section = getPaid.getByTestId('easy-split');
  await expect(section).toBeVisible();
  await expect(section).toContainText('Cashfree must verify your bank account before you can receive these settlements');
  await expect(section.getByTestId('easy-split-status')).toHaveText('Not submitted');
  // Nothing to re-check before anything was sent.
  await expect(section.getByTestId('easy-split-refresh')).toHaveCount(0);

  await section.getByTestId('easy-split-submit').click();
  const form = page.getByTestId('easy-split-form');
  await expect(form).toBeVisible();

  const account = uniqueAccount();
  const send = page.getByTestId('easy-split-send');

  await form.getByLabel('Account holder name').fill('Audit Vendor B');
  await form.getByLabel('Account number', { exact: true }).fill(account);
  await form.getByLabel('Confirm account number').fill(`${account.slice(0, -1)}0`);
  await form.getByLabel('IFSC').fill('hdfc0001234');
  await expect(form).toContainText('The account numbers do not match');
  await expect(send).toBeDisabled();

  await form.getByLabel('Confirm account number').fill(account);
  await expect(form.getByLabel('IFSC')).toHaveValue('HDFC0001234');
  await expect(send).toBeEnabled();
  await send.click();

  // Sent: the form is gone and only the masked account remains.
  await expect(form).toHaveCount(0);
  await expect(section.getByTestId('easy-split-status')).toHaveText('Pending verification');
  await expect(section.getByTestId('easy-split-bank')).toContainText(`••••${account.slice(-4)}`);
  await expect(section.getByTestId('easy-split-bank')).toContainText('HDFC0001234');
  expect(await page.content()).not.toContain(account);
  await expect(section.getByTestId('easy-split-submit')).toHaveCount(0);

  await section.getByTestId('easy-split-refresh').click();
  await expect(section.getByTestId('easy-split-status')).toHaveText('Verified');
  await expect(section).toContainText('You can receive product-payment settlements');

  // The server's record, not the page's memory.
  await page.reload();
  await expect(page.getByTestId('easy-split-status')).toHaveText('Verified');
  expect(await page.content()).not.toContain(account);
});

test('a refusal from the server is shown in the form, and the typed numbers are cleared', async ({ page, signIn }) => {
  await signIn('vendor');

  await page.route('**/api/v1/vendor/payouts/easy-split', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, message: 'Cashfree could not be reached. Please try again in a few minutes.' }),
    });
  });

  await page.goto('/vendor/settlements');
  const section = page.getByTestId('easy-split');
  await expect(section).toBeVisible();
  const status = await section.getByTestId('easy-split-status').textContent();
  test.skip(status !== 'Not submitted' && status !== 'Rejected' && status !== 'Failed', 'Needs a state that allows submission.');

  await section.getByTestId('easy-split-submit').click();
  const form = page.getByTestId('easy-split-form');
  await form.getByLabel('Account holder name').fill('Audit Vendor A');
  await form.getByLabel('Account number', { exact: true }).fill('123456789012');
  await form.getByLabel('Confirm account number').fill('123456789012');
  await form.getByLabel('IFSC').fill('ICIC0000001');
  await page.getByTestId('easy-split-send').click();

  await expect(form).toContainText('Cashfree could not be reached');
  await expect(form.getByLabel('Account number', { exact: true })).toHaveValue('');
  await expect(form.getByLabel('Confirm account number')).toHaveValue('');
  // Still not submitted: nothing changed on the server.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(section.getByTestId('easy-split-status')).toHaveText(status);
});

test('the existing payout destination ("Add bank details" / "Change") is still there beside it', async ({ page, signIn }) => {
  await signIn('vendor');
  await page.goto('/vendor/settlements');
  const getPaid = page.getByTestId('get-paid');
  await expect(getPaid.getByRole('heading', { name: 'Get paid' })).toBeVisible();
  await expect(
    getPaid.getByRole('button', { name: 'Add bank details' }).or(getPaid.getByRole('button', { name: 'Change' })),
  ).toBeVisible();
  // Cashfree Easy Split settles sales directly, so withdrawing a balance is not part of
  // "Get paid"; it lives with the sales not settled by Cashfree, when there are any.
  await expect(getPaid.getByRole('button', { name: /^Request / })).toHaveCount(0);
});
