import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test, expect, settled, API_URL } from '../fixtures.mjs';

/**
 * Seller verification documents, through the real form, with real files.
 *
 * Every file is written to disk and chosen by PATH, so Chromium types it from
 * its extension exactly as the native file picker does. Handing Playwright a
 * buffer with a `mimeType` would be the test choosing the type instead.
 *
 * Two reports shaped this spec. A PDF was refused with "Unsupported file type:
 * application/pdf", because the route used the product-photo filter. Then a
 * file named "Vtech RC GST.pdf" was refused as "not a supported document": it
 * was 0 bytes — a download or export that never finished — and the message
 * sent the seller looking for a format problem. The refusal also stayed on
 * screen after a good PDF was chosen, so the good PDF looked rejected too.
 *
 * This stack's API has no media storage configured, so an upload that passes
 * every check stops at 503 "Media storage is not configured". The spec reads
 * the API's own health report and expects 201 instead when storage is there.
 */

const DOCUMENTS = '/api/v1/vendor/documents';

/** A small, well-formed, single-page PDF — header, objects, xref table, trailer. */
function realPdf(text = 'GST registration certificate') {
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

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** A ZIP local-file header. */
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);

function fileOnDisk(name, bytes) {
  const path = test.info().outputPath(name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

const fileInput = (page) => page.locator('input[type="file"]');
const uploadButton = (page) => page.getByRole('button', { name: /^upload$/i });

async function openDocuments(page, signIn) {
  await signIn('vendor');
  await page.goto('/vendor');
  await settled(page);
  await expect(page.getByText('Verification documents', { exact: true })).toBeVisible();
}

/** Choose a file, and return the File object the browser built for it. */
async function choose(page, path) {
  await fileInput(page).setInputFiles(path);
  return fileInput(page).evaluate((input) => {
    const file = input.files?.[0];
    return file ? { name: file.name, type: file.type, size: file.size } : null;
  });
}

async function upload(page) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === DOCUMENTS && r.request().method() === 'POST',
    ),
    uploadButton(page).click(),
  ]);
  const body = await response.json().catch(() => ({}));
  return { status: response.status(), message: body.message ?? '' };
}

async function storageConfigured(page) {
  const response = await page.request.get(`${API_URL}/api/v1/health`);
  const body = await response.json();
  return body.data?.cloudinary !== 'not_configured';
}

/** Expect the result of an upload that passed every check. */
async function expectAccepted(page, result, filename) {
  expect(result.message).not.toMatch(/unsupported|not a supported|do not match|empty/i);

  if (await storageConfigured(page)) {
    expect(result.status).toBe(201);
    await expect(page.getByText(filename)).toBeVisible();
  } else {
    // Every check passed; this stack simply has nowhere to put the file.
    expect(result.status).toBe(503);
    await expect(
      page.getByRole('alert').filter({ hasText: /media storage is not configured/i }),
    ).toBeVisible();
  }
}

/** The only failed API calls these specs expect are their own refused or unstorable uploads. */
function expectOnlyUploadRefusals(page) {
  expect(page.consoleErrors, `console errors:\n${page.consoleErrors.join('\n')}`).toEqual([]);
  const unexpected = page.networkFailures.filter(
    (line) => !/^POST \S+\/api\/v1\/vendor\/documents — HTTP (400|503)$/.test(line),
  );
  expect(unexpected, `unexpected failed API calls:\n${unexpected.join('\n')}`).toEqual([]);
}

test.describe('seller verification documents', () => {
  test('a real PDF passes the page and the server checks', async ({ page, signIn }) => {
    await openDocuments(page, signIn);
    const pdf = realPdf();

    expect(await choose(page, fileOnDisk('gst-certificate.pdf', pdf))).toEqual({
      name: 'gst-certificate.pdf',
      type: 'application/pdf',
      size: pdf.length,
    });
    await expect(uploadButton(page)).toBeEnabled();

    await expectAccepted(page, await upload(page), 'gst-certificate.pdf');
    expectOnlyUploadRefusals(page);
  });

  test('a supported image still goes through', async ({ page, signIn }) => {
    await openDocuments(page, signIn);

    expect(await choose(page, fileOnDisk('bank-proof.png', PNG))).toMatchObject({ type: 'image/png' });

    await expectAccepted(page, await upload(page), 'bank-proof.png');
    expectOnlyUploadRefusals(page);
  });

  test('an empty file is stopped on the page with the real reason, and nothing is sent', async ({ page, signIn }) => {
    await openDocuments(page, signIn);

    const posts = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === DOCUMENTS && request.method() === 'POST') posts.push(request.url());
    });

    expect(await choose(page, fileOnDisk('Vtech RC GST.pdf', Buffer.alloc(0)))).toEqual({
      name: 'Vtech RC GST.pdf',
      type: 'application/pdf',
      size: 0,
    });

    await expect(
      page.getByRole('alert').filter({ hasText: /Vtech RC GST\.pdf\W+is empty \(0 bytes\)/ }),
    ).toBeVisible();
    await expect(page.getByText(/not a supported document/i)).toHaveCount(0);
    await expect(uploadButton(page)).toBeDisabled();

    // A real file clears the problem.
    await choose(page, fileOnDisk('gst-certificate.pdf', realPdf()));
    await expect(page.getByText(/is empty \(0 bytes\)/)).toHaveCount(0);
    await expect(uploadButton(page)).toBeEnabled();

    expect(posts, 'an empty file was sent to the server').toEqual([]);
    page.expectClean();
  });

  for (const refused of [
    {
      label: 'a text file',
      name: 'notes.txt',
      bytes: Buffer.from('GST number: applied for'),
      reason: /Unsupported file type: text\/plain/,
    },
    {
      label: 'a ZIP archive',
      name: 'documents.zip',
      bytes: ZIP,
      reason: /Unsupported file type: /,
    },
    {
      label: 'a PNG renamed to .pdf',
      name: 'scan.pdf',
      bytes: PNG,
      reason: /contents do not match its declared type/,
    },
    {
      label: 'a text file renamed to .pdf',
      name: 'certificate.pdf',
      bytes: Buffer.from('This is not a PDF.'),
      reason: /not a supported document/,
    },
  ]) {
    test(`${refused.label} is refused by the server, with the reason`, async ({ page, signIn }) => {
      await openDocuments(page, signIn);

      await choose(page, fileOnDisk(refused.name, refused.bytes));
      const result = await upload(page);

      expect(result.status).toBe(400);
      expect(result.message).toMatch(refused.reason);
      await expect(page.getByRole('alert').filter({ hasText: refused.reason })).toBeVisible();
      expectOnlyUploadRefusals(page);
    });
  }

  test('choosing another file clears the previous refusal', async ({ page, signIn }) => {
    await openDocuments(page, signIn);

    await choose(page, fileOnDisk('notes.txt', Buffer.from('not a document')));
    expect((await upload(page)).status).toBe(400);
    await expect(page.getByRole('alert').filter({ hasText: /Unsupported file type/ })).toBeVisible();

    await choose(page, fileOnDisk('gst-certificate.pdf', realPdf()));

    await expect(page.getByText(/Unsupported file type/)).toHaveCount(0);
    await expect(uploadButton(page)).toBeEnabled();
    expectOnlyUploadRefusals(page);
  });
});
