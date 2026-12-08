/**
 * ==========================================================================
 *  IS THIS A WELL-FORMED PNG OR JPEG THE INVOICE PDF CAN EMBED?
 * ==========================================================================
 *
 * The upload check (`detectImageType`) reads a file's first bytes. That is
 * enough to know what a file claims to be, not that it is whole — and the PDF
 * library trusts the structure it is given. A PNG whose last chunk claims to be
 * gigabytes long (a truncated file, or a crafted one) passes the signature
 * check and then holds the PDF renderer for many seconds before it fails, on
 * the thread that serves every other request.
 *
 * So invoice artwork is walked, cheaply and with every length bounded by the
 * buffer it is in:
 *
 *   PNG   IHDR first, every chunk inside the file with a correct CRC, at least
 *         one IDAT, and IEND — the standard's own rules.
 *   JPEG  SOI, then well-formed marker segments up to the frame header (SOF),
 *         which gives the size, before any scan data begins.
 *
 * and the image's dimensions are capped. It is used when a seller uploads a
 * logo or signature and again before one is drawn, so a file that is not
 * embeddable is refused at the door and, if one ever were stored, left out of
 * the invoice rather than stalling it.
 *
 * Returns `{ type, width, height }`, or null.
 */

export const IMAGE_BOUNDS = Object.freeze({ maxSide: 4000, maxPixels: 8_000_000 });

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_COLOR_TYPES = new Set([0, 2, 3, 4, 6]);
const PNG_BIT_DEPTHS = new Set([1, 2, 4, 8, 16]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer, start, end) {
  let c = 0xffffffff;
  for (let index = start; index < end; index += 1) c = CRC_TABLE[(c ^ buffer[index]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function withinBounds(width, height) {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= IMAGE_BOUNDS.maxSide &&
    height <= IMAGE_BOUNDS.maxSide &&
    width * height <= IMAGE_BOUNDS.maxPixels
  );
}

function inspectPng(buffer) {
  if (buffer.length < PNG_SIGNATURE.length + 12 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;

  let offset = 8;
  let header = null;
  let sawData = false;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (length > buffer.length || dataEnd + 4 > buffer.length) return null;

    const type = buffer.toString('latin1', offset + 4, dataStart);
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    if (crc32(buffer, offset + 4, dataEnd) !== buffer.readUInt32BE(dataEnd)) return null;

    if (!header) {
      if (type !== 'IHDR' || length !== 13) return null;
      header = {
        width: buffer.readUInt32BE(dataStart),
        height: buffer.readUInt32BE(dataStart + 4),
        bitDepth: buffer[dataStart + 8],
        colorType: buffer[dataStart + 9],
        compression: buffer[dataStart + 10],
        filter: buffer[dataStart + 11],
        interlace: buffer[dataStart + 12],
      };
      if (
        !PNG_BIT_DEPTHS.has(header.bitDepth) ||
        !PNG_COLOR_TYPES.has(header.colorType) ||
        header.compression !== 0 ||
        header.filter !== 0 ||
        header.interlace > 1
      ) {
        return null;
      }
    } else if (type === 'IDAT') {
      sawData = true;
    } else if (type === 'IEND') {
      if (!sawData || !withinBounds(header.width, header.height)) return null;
      return { type: 'image/png', width: header.width, height: header.height };
    }

    offset = dataEnd + 4;
  }

  return null; // no IEND: incomplete
}

const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function inspectJpeg(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;

  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    let marker = buffer[offset + 1];
    // Fill bytes: any number of 0xFF before a marker.
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    // Markers with no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    // End of image, or the scan, before any frame header: nothing to size.
    if (marker === 0xd9 || marker === 0xda) return null;

    if (offset + 4 > buffer.length) return null;
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > buffer.length) return null;

    if (SOF_MARKERS.has(marker)) {
      if (length < 8) return null;
      const height = buffer.readUInt16BE(offset + 5);
      const width = buffer.readUInt16BE(offset + 7);
      return withinBounds(width, height) ? { type: 'image/jpeg', width, height } : null;
    }

    offset += 2 + length;
  }

  return null;
}

export function inspectEmbeddableImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  return inspectPng(buffer) ?? inspectJpeg(buffer);
}

export default inspectEmbeddableImage;
