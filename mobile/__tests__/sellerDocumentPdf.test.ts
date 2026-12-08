/**
 * ==========================================================================
 *  A PDF CHOSEN AS A SELLER'S VERIFICATION DOCUMENT
 * ==========================================================================
 *
 * What the phone's file chooser hands over becomes the `{ uri, name, type }`
 * the upload sends. The server decides what it accepts — it reads the file's
 * own bytes — so this only pins down what is said BEFORE a request is spent,
 * and that a PDF is always sent as `application/pdf`.
 */
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-image-picker', () => ({}));

// eslint-disable-next-line import/first
import { toPickedPdf } from '../src/components/vendor/SellerImagePicker';

describe('a chosen PDF', () => {
  it('is sent as application/pdf with its own name and size', () => {
    const { file, problem } = toPickedPdf({
      uri: 'file:///cache/gst-certificate.pdf',
      name: 'gst-certificate.pdf',
      mimeType: 'application/pdf',
      size: 48_213,
    });

    expect(problem).toBeUndefined();
    expect(file).toEqual({
      uri: 'file:///cache/gst-certificate.pdf',
      name: 'gst-certificate.pdf',
      type: 'application/pdf',
      size: 48_213,
    });
  });

  it('is recognised by its extension when the chooser reports no type', () => {
    const { file } = toPickedPdf({ uri: 'file:///cache/pan.PDF', name: 'pan.PDF', mimeType: null });
    expect(file?.type).toBe('application/pdf');
  });

  it('is refused here when it is empty — nothing would be uploaded', () => {
    const { file, problem } = toPickedPdf({
      uri: 'file:///cache/empty.pdf',
      name: 'empty.pdf',
      mimeType: 'application/pdf',
      size: 0,
    });
    expect(file).toBeUndefined();
    expect(problem).toMatch(/empty \(0 bytes\)/);
  });

  it.each([
    ['a spreadsheet', 'accounts.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['a picture renamed .pdf', 'photo.pdf', 'image/jpeg'],
    ['a file with no type and another extension', 'notes.txt', null],
  ])('%s is not offered to the server as a PDF', (_what, name, mimeType) => {
    const { file, problem } = toPickedPdf({ uri: `file:///cache/${name}`, name, mimeType, size: 100 });
    expect(file).toBeUndefined();
    expect(problem).toMatch(/not a PDF/);
  });
});
