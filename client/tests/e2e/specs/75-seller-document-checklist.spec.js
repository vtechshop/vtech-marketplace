import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test, expect, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  GST CERTIFICATE AND PAN CARD: UPLOADED, SHOWN, AND TICKED
 * ==========================================================================
 *
 * THE BUG THIS HOLDS SHUT: after uploading one document the upload form was
 * reset with `form.reset()`, which put the "Document type" list back to "GST
 * certificate" on screen while React still held the previous choice. The next
 * file went up as that previous type, so after "uploading both" one of them
 * was stored twice and the other stayed "— attach below" for good.
 *
 * Every assertion reads what the server returned: the ticks come from the
 * server's evaluated checklist and survive a reload.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function login(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

/** A new seller of its own, PENDING, with every detail filled in but no documents. */
async function freshSeller(request) {
  const email = `e2e.docs.${Date.now()}${Math.floor(Math.random() * 1000)}@example.com`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Docs', lastName: 'Tester', email, password: PASSWORD },
  });
  expect(registered.status()).toBe(201);
  const applied = await request.post(`${API}/vendor/register`, {
    ...bearer(await login(request, email)),
    data: {
      businessName: `E2E Docs ${Date.now()}`,
      sellerType: 'RETAILER',
      gstNumber: '27AAPFU0939F1ZV',
      panNumber: 'AAPFU0939F',
    },
  });
  expect(applied.status()).toBe(201);
  const token = await login(request, email);
  const details = await request.patch(`${API}/vendor/profile`, {
    ...bearer(token),
    data: { contactPerson: 'Docs Tester', businessEmail: email, businessPhone: '9876543210' },
  });
  expect(details.status()).toBe(200);
  return { email };
}

async function signInAs(page, email) {
  await page.goto('/');
  await page.context().clearCookies();
  await page.evaluate(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      /* signed out either way */
    }
  });
  await page.goto('/login');
  const emailField = page.getByLabel(/email/i);
  await expect(emailField).toBeVisible({ timeout: 30_000 });
  await emailField.fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/** A small, well-formed, single-page PDF. */
function realPdf(text) {
  const content = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

function fileOnDisk(name, bytes) {
  const path = test.info().outputPath(name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

const requirement = (page, key) => page.getByTestId(`requirement-${key}`);
const docStatus = (page, type) => page.getByTestId(`required-document-${type}`);
const typeSelect = (page) => page.getByTestId('document-type');
const uploadForm = (page) => page.getByTestId('document-upload-form');

async function storageConfigured(request) {
  const response = await request.get(`${API_URL}/api/v1/health`);
  const body = await response.json();
  return body.data?.cloudinary !== 'not_configured';
}

/** Upload the file and return the response and the document type the request actually carried. */
async function uploadFile(page, path) {
  await uploadForm(page).locator('input[type="file"]').setInputFiles(path);
  const done = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/v1/vendor/documents' && response.request().method() === 'POST',
  );
  await uploadForm(page).getByRole('button', { name: /^upload$/i }).click();
  const response = await done;
  // Chromium does not expose a file upload's body, so the page records the
  // "type" field it appended (see recordSentTypes).
  const sentType = await page.evaluate(() => window.__sentDocumentTypes.at(-1));
  return { response, sentType };
}

async function expectState(page, { gst, pan }) {
  await expect(requirement(page, 'gstCertificate')).toHaveAttribute('data-satisfied', String(gst));
  await expect(requirement(page, 'panCard')).toHaveAttribute('data-satisfied', String(pan));
  await expect(docStatus(page, 'GST_CERTIFICATE')).toHaveAttribute('data-uploaded', String(gst));
  await expect(docStatus(page, 'PAN_CARD')).toHaveAttribute('data-uploaded', String(pan));
}

/** Remember every "type" field the page puts in a FormData, in order. */
async function recordSentTypes(page) {
  await page.addInitScript(() => {
    window.__sentDocumentTypes = [];
    const append = FormData.prototype.append;
    FormData.prototype.append = function (name, value, ...rest) {
      if (name === 'type') window.__sentDocumentTypes.push(String(value));
      return append.call(this, name, value, ...rest);
    };
  });
}

async function openOnboarding(page, request) {
  await recordSentTypes(page);
  const seller = await freshSeller(request);
  await signInAs(page, seller.email);
  await page.goto('/vendor');
  await expect(page.getByText('Verification documents', { exact: true })).toBeVisible();
}

test('the type that goes up is the type on screen, and a failed upload ticks nothing', async ({ page, request }) => {
  await openOnboarding(page, request);

  await expectState(page, { gst: false, pan: false });
  await expect(requirement(page, 'gstCertificate')).toContainText('attach below');
  await expect(requirement(page, 'panCard')).toContainText('attach below');
  await expect(docStatus(page, 'PAN_CARD')).toContainText('Not uploaded yet');

  // A refused file: an error is shown, nothing is ticked.
  const bad = await uploadFile(page, fileOnDisk('not-a-pdf.pdf', Buffer.from('PK\u0003\u0004 not a pdf')));
  expect(bad.response.status()).toBe(400);
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expectState(page, { gst: false, pan: false });

  // THE REGRESSION: after a submit the list used to snap back to "GST
  // certificate" on screen while PAN_CARD was still what would be sent.
  // Whatever the server answers, the list and the request must agree.
  await typeSelect(page).selectOption('PAN_CARD');
  const pan = await uploadFile(page, fileOnDisk('my-pan-card.pdf', realPdf('PAN card')));
  expect(pan.sentType).toBe('PAN_CARD');
  if (pan.response.status() !== 201) {
    // Not stored (this stack may have no media storage): still PAN on screen, nothing ticked.
    await expect(typeSelect(page)).toHaveValue('PAN_CARD');
    await expectState(page, { gst: false, pan: false });
    await typeSelect(page).selectOption('GST_CERTIFICATE');
  } else {
    // Stored: the next missing document is offered.
    await expect(typeSelect(page)).toHaveValue('GST_CERTIFICATE');
  }
  const gst = await uploadFile(page, fileOnDisk('gst-certificate.pdf', realPdf('GST certificate')));
  expect(gst.sentType).toBe('GST_CERTIFICATE');
});

test('PAN then GST: each is ticked, shown, kept on reload, and unticked on delete', async ({ page, request }) => {
  test.skip(!(await storageConfigured(request)), 'This stack has no media storage, so no upload can be stored.');
  await openOnboarding(page, request);

  await typeSelect(page).selectOption('PAN_CARD');
  const pan = await uploadFile(page, fileOnDisk('my-pan-card.pdf', realPdf('PAN card')));
  expect(pan.response.status()).toBe(201);
  expect((await pan.response.json()).data.document.type).toBe('PAN_CARD');
  await expectState(page, { gst: false, pan: true });
  await expect(docStatus(page, 'PAN_CARD')).toContainText('my-pan-card.pdf');
  await expect(requirement(page, 'gstCertificate')).toContainText('attach below');

  await expect(typeSelect(page)).toHaveValue('GST_CERTIFICATE');
  const gst = await uploadFile(page, fileOnDisk('gst-certificate.pdf', realPdf('GST certificate')));
  expect(gst.response.status()).toBe(201);
  await expectState(page, { gst: true, pan: true });
  await expect(docStatus(page, 'GST_CERTIFICATE')).toContainText('gst-certificate.pdf');
  await expect(page.getByTestId('seller-missing-requirements')).toHaveCount(0);

  await page.reload();
  await expectState(page, { gst: true, pan: true });

  const panRow = page.locator('li', { hasText: 'my-pan-card.pdf' }).filter({ has: page.getByRole('button', { name: 'Remove' }) });
  await panRow.getByRole('button', { name: 'Remove' }).click();
  await expectState(page, { gst: true, pan: false });
  await expect(page.getByRole('button', { name: /submit for review/i })).toBeDisabled();

  const gstRow = page.locator('li', { hasText: 'gst-certificate.pdf' }).filter({ has: page.getByRole('button', { name: 'Remove' }) });
  await gstRow.getByRole('button', { name: 'Remove' }).click();
  await expectState(page, { gst: false, pan: false });
});
