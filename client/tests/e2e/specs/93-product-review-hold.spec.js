import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A PRODUCT WAITING FOR AN ADMIN CHECK
 * ==========================================================================
 *
 * Owner's decision (2027-01-02): a submitted product that does not go live by
 * itself waits for an administrator. The seller's product page says so, and
 * the administrators get an "awaiting approval" notice that opens the review
 * queue. This stack runs with no AI review (AI_REVIEW_PROVIDER=off), so
 * nothing specific is noticed and the seller gets no reasons notice; the
 * reasons themselves are covered by the server suite
 * (productReviewHold.api.test.js) and the app's tests.
 *
 * A seeded published product is sent back to review through the real seller
 * endpoints and put back (published) before the test ends.
 */

const API = `${API_URL}/api/v1`;
const auth = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.ok(), `could not sign in ${email}`).toBe(true);
  return (await response.json()).data.accessToken;
}

/** Third from the END of the seeded vendor's published list: spec 65 uses the last two. */
async function publishedProduct(request, vendorToken) {
  const response = await request.get(`${API}/vendor/products?limit=60&status=PUBLISHED`, auth(vendorToken));
  expect(response.ok()).toBe(true);
  const items = (await response.json()).data.sort((a, b) => a.sku.localeCompare(b.sku));
  const product = items[items.length - 3];
  expect(product, 'the seed should leave enough published products').toBeTruthy();
  return product;
}

async function restore(request, vendorToken, adminToken, productId) {
  const current = (await (await request.get(`${API}/vendor/products/${productId}`, auth(vendorToken))).json()).data.product;
  if (current.status === 'PUBLISHED') return;
  if (current.status !== 'PENDING_REVIEW') {
    if (current.status !== 'DRAFT') {
      await request.patch(`${API}/vendor/products/${productId}`, { ...auth(vendorToken), data: { name: current.name } });
    }
    await request.post(`${API}/vendor/products/${productId}/submit`, auth(vendorToken));
  }
  const reviewed = await request.post(`${API}/admin/products/${productId}/review`, {
    ...auth(adminToken),
    data: { decision: 'APPROVED', reviewNote: 'Restored by the e2e suite' },
  });
  expect(reviewed.ok(), 'could not restore the product').toBe(true);
}

const inbox = async (request, token, audience) =>
  (await (await request.get(`${API}/${audience}/notifications?limit=50`, auth(token))).json()).data;

test('the seller sees it is waiting for an admin check, and the admins are asked to approve it', async ({ page, request, signIn }) => {
  test.setTimeout(120_000);
  const vendorToken = await tokenFor(request, ACCOUNTS.vendor);
  const adminToken = await tokenFor(request, ACCOUNTS.admin);
  const product = await publishedProduct(request, vendorToken);

  try {
    // Back to review the way a seller does: an edit (to DRAFT), then submit.
    const edited = await request.patch(`${API}/vendor/products/${product.id}`, { ...auth(vendorToken), data: { name: product.name } });
    expect(edited.ok(), 'seller edit failed').toBe(true);
    const submitted = await request.post(`${API}/vendor/products/${product.id}/submit`, auth(vendorToken));
    expect(submitted.ok(), 'submit failed').toBe(true);

    // The seller's product detail carries the hold: no review ran, so no reasons.
    const detail = (await (await request.get(`${API}/vendor/products/${product.id}`, auth(vendorToken))).json()).data;
    expect(detail.reviewHold).toEqual({ status: 'WAITING_FOR_ADMIN', reasons: [], checkedAt: null });

    // The administrators are told, with a link to the review queue.
    const asked = (await inbox(request, adminToken, 'admin')).filter(
      (entry) => entry.type === 'ADMIN_PRODUCT_AWAITING_REVIEW' && entry.body.startsWith(`${product.name} from `),
    );
    expect(asked.length).toBeGreaterThanOrEqual(1);
    expect(asked[0]).toMatchObject({ title: 'A product is awaiting approval', link: '/admin/products' });
    expect(asked[0].body).toMatch(/is waiting for approval\.$/);

    // With no AI review, the seller gets no reasons notice.
    const sellerNotices = (await inbox(request, vendorToken, 'vendor')).filter(
      (entry) => entry.type === 'PRODUCT_HELD_FOR_REVIEW' && entry.link === `/vendor/products/${product.id}`,
    );
    expect(sellerNotices).toHaveLength(0);

    // The seller's page.
    await signIn('vendor');
    await page.goto(`/vendor/products/${product.id}`);
    await settled(page);
    const hold = page.getByTestId('product-review-hold');
    await expect(hold).toHaveAttribute('data-status', 'WAITING_FOR_ADMIN');
    await expect(hold).toContainText('Waiting for an admin check');
    await expect(hold).toContainText('An admin will approve it or tell you what to change.');
    await expect(hold).toContainText('withdraw it to draft, correct it and submit it again');
    await expect(page.getByTestId('product-review-hold-reasons')).toHaveCount(0);

    page.expectClean();
  } finally {
    await restore(request, vendorToken, adminToken, product.id);
  }
});
