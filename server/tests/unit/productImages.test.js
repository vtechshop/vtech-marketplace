import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * ==========================================================================
 *  PRODUCT IMAGES FOR AN AI REVIEW — fetched safely (Phase 3)
 * ==========================================================================
 *
 * Every network call is stubbed; nothing reaches Cloudinary. What is checked:
 * that only a product-media public id ever becomes a URL, that the URL is
 * pinned to this cloud's delivery path, that a stored `media.url` is never
 * fetched, and that what comes back is a bounded, well-formed JPEG with its
 * metadata removed.
 */

const config = vi.hoisted(() => ({ cloud: 'testcloud', signed: false, apiKey: 'test-cloudinary-key', apiSecret: 'test-cloudinary-secret-not-real' }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      CLOUDINARY_FOLDER: 'marketplace',
      get CLOUDINARY_CLOUD_NAME() {
        return config.cloud;
      },
      get AI_REVIEW_IMAGE_SIGNED_URLS() {
        return config.signed;
      },
      get CLOUDINARY_API_KEY() {
        return config.apiKey;
      },
      get CLOUDINARY_API_SECRET() {
        return config.apiSecret;
      },
    },
  };
});

const images = await import('../../src/services/aiReview/productImages.js');
const { AI_REVIEW_IMAGE_LIMITS } = await import('../../src/constants/aiReview.js');

/* ------------------------------------------------------------- JPEG fixtures */

const segment = (marker, payload) => {
  const length = payload.length + 2;
  return Buffer.concat([Buffer.from([0xff, marker, length >> 8, length & 0xff]), payload]);
};
const frame = (width, height) =>
  segment(0xc0, Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]));
const SCAN = Buffer.concat([
  segment(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0])),
  Buffer.from([0x12, 0x34, 0x56, 0xff, 0x00, 0x78, 0xff, 0xd9]),
]);

/** A small structurally valid JPEG, with EXIF/GPS, IPTC and a comment unless told otherwise. */
function jpeg({ width = 200, height = 120, metadata = true, sof = true } = {}) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    ...(metadata
      ? [
          segment(0xe1, Buffer.from('Exif\0\0GPS-SECRET-12.9716N-77.5946E', 'latin1')),
          segment(0xed, Buffer.from('Photoshop 3.0\0IPTC-SECRET-BYLINE', 'latin1')),
          segment(0xfe, Buffer.from('COMMENT-SECRET-SERIAL', 'latin1')),
        ]
      : []),
    segment(0xdb, Buffer.alloc(65, 1)),
    ...(sof ? [frame(width, height)] : []),
    SCAN,
  ]);
}

const jpegResponse = (body, { status = 200, type = 'image/jpeg' } = {}) =>
  new Response(body, { status, headers: { 'content-type': type } });

const product = (publicIds) => ({
  media: publicIds.map((publicId, position) => ({
    kind: 'IMAGE',
    publicId,
    position,
    url: `https://evil.example/steal?id=${position}`,
    alt: `alt text ${position}`,
  })),
});

let fetchSpy;

beforeEach(() => {
  Object.assign(config, { cloud: 'testcloud', signed: false, apiKey: 'test-cloudinary-key', apiSecret: 'test-cloudinary-secret-not-real' });
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('network access is disabled in tests');
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* ========================================================================== */

describe('which images, in what order', () => {
  it('IMAGE assets only, by position', () => {
    const list = images.eligibleImages({
      media: [
        { kind: 'IMAGE', publicId: 'marketplace/products/c', position: 2 },
        { kind: 'VIDEO', publicId: 'marketplace/products/v', position: 0 },
        { kind: 'IMAGE', publicId: 'marketplace/products/a', position: 0 },
        { kind: 'DOCUMENT', publicId: 'marketplace/products/d', position: 1 },
        { kind: 'IMAGE', publicId: 'marketplace/products/b', position: 1 },
      ],
    });
    expect(list.map((image) => image.publicId)).toEqual(['marketplace/products/a', 'marketplace/products/b', 'marketplace/products/c']);
  });
});

describe('a public id becomes a URL only if it is a product image', () => {
  it('a product image: exactly this cloud, delivery type upload, bounded JPEG, no analytics query', () => {
    expect(images.deliveryUrlFor('marketplace/products/kettle_1')).toBe(
      'https://res.cloudinary.com/testcloud/image/upload/c_limit,h_1024,w_1024/f_jpg,q_auto:good/v1/marketplace/products/kettle_1',
    );
  });

  it('signed, when the account requires it — and still pinned', () => {
    config.signed = true;
    const url = images.deliveryUrlFor('marketplace/products/kettle_1');
    expect(url).toMatch(/^https:\/\/res\.cloudinary\.com\/testcloud\/image\/upload\/s--[A-Za-z0-9_-]{8}--\/c_limit/);
    expect(url).not.toContain('test-cloudinary-secret-not-real');
    expect(images.isAllowedDeliveryUrl(url, 'marketplace/products/kettle_1')).toBe(true);
  });

  for (const publicId of [
    'marketplace/sellers/documents/gst-certificate',
    'marketplace/sellers/verification/pan',
    'marketplace/b2b/contracts/deal',
    'marketplace/products/../sellers/documents/gst',
    'marketplace/products/sub/deeper',
    'products/kettle_1',
    'other-root/products/kettle_1',
    'https://evil.example/x.jpg',
    '//evil.example/x',
    '',
    null,
  ]) {
    it(`refused: ${JSON.stringify(publicId)}`, () => {
      expect(images.deliveryUrlFor(publicId)).toBeNull();
    });
  }

  it('no cloud name, no URL at all', () => {
    config.cloud = undefined;
    expect(images.deliveryConfigured()).toBe(false);
    expect(images.deliveryUrlFor('marketplace/products/kettle_1')).toBeNull();
  });
});

describe('the URL check pins host, cloud, path and id', () => {
  const id = 'marketplace/products/kettle_1';
  const good = `https://res.cloudinary.com/testcloud/image/upload/c_limit,h_1024,w_1024/f_jpg,q_auto:good/v1/${id}`;

  it('accepts the delivery URL', () => {
    expect(images.isAllowedDeliveryUrl(good, id)).toBe(true);
  });

  for (const [name, url] of Object.entries({
    'plain http': good.replace('https:', 'http:'),
    'another host': good.replace('res.cloudinary.com', 'res.cloudinary.com.evil.example'),
    'a lookalike host': good.replace('res.cloudinary.com', 'res-cloudinary.com'),
    'user info': good.replace('https://', 'https://user:pass@'),
    'a port': good.replace('res.cloudinary.com', 'res.cloudinary.com:8443'),
    'a query': `${good}?x=1`,
    'a fragment': `${good}#x`,
    'another cloud': good.replace('/testcloud/', '/othercloud/'),
    'a private delivery type': good.replace('/image/upload/', '/image/authenticated/'),
    'raw resource': good.replace('/image/upload/', '/raw/upload/'),
    'another id': good.replace('kettle_1', 'kettle_2'),
    'traversal': good.replace('/v1/', '/v1/../'),
    'an injected path step': good.replace('/v1/', '/v1/x/../'),
    'not a URL': 'not a url',
  })) {
    it(`refuses ${name}`, () => {
      expect(images.isAllowedDeliveryUrl(url, id)).toBe(false);
    });
  }
});

describe('a JPEG, read and stripped', () => {
  it('reads the dimensions and drops EXIF/GPS, IPTC and comments', () => {
    const result = images.inspectJpeg(jpeg({ width: 640, height: 480 }));
    expect(result).toMatchObject({ ok: true, width: 640, height: 480 });
    const text = result.data.toString('latin1');
    for (const secret of ['GPS-SECRET', 'Exif', 'IPTC-SECRET', 'Photoshop', 'COMMENT-SECRET']) {
      expect(text).not.toContain(secret);
    }
    // Still a JPEG: start, frame, scan and end are kept.
    expect(result.data.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(result.data.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(images.inspectJpeg(result.data)).toMatchObject({ ok: true, width: 640, height: 480 });
  });

  it('a progressive JPEG (SOF2) is read too', () => {
    const progressive = Buffer.from(jpeg());
    const at = progressive.indexOf(Buffer.from([0xff, 0xc0]));
    progressive[at + 1] = 0xc2;
    expect(images.inspectJpeg(progressive)).toMatchObject({ ok: true, width: 200, height: 120 });
  });

  it('larger than 1024px a side → TOO_LARGE; smaller than 64px → UNSUPPORTED', () => {
    expect(images.inspectJpeg(jpeg({ width: 1025, height: 100 }))).toEqual({ ok: false, outcome: 'TOO_LARGE' });
    expect(images.inspectJpeg(jpeg({ width: 100, height: 4000 }))).toEqual({ ok: false, outcome: 'TOO_LARGE' });
    expect(images.inspectJpeg(jpeg({ width: 63, height: 100 }))).toEqual({ ok: false, outcome: 'UNSUPPORTED' });
    expect(images.inspectJpeg(jpeg({ width: 1024, height: 64 }))).toMatchObject({ ok: true });
  });

  it('anything that is not a well-formed JPEG → UNSUPPORTED', () => {
    const good = jpeg();
    for (const bad of [
      Buffer.alloc(0),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      good.subarray(0, 30), // truncated inside a segment
      jpeg({ sof: false }), // a scan with no frame header
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]), // start and end, no image
      Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0x00, 0x11, 0x22])]), // not a marker
    ]) {
      expect(images.inspectJpeg(bad)).toEqual({ ok: false, outcome: 'UNSUPPORTED' });
    }
  });
});

describe('fetching a review’s images', () => {
  const ids = (count) => Array.from({ length: count }, (_, index) => `marketplace/products/p_${index}`);
  const urlsFetched = () => fetchSpy.mock.calls.map(([url]) => String(url));

  it('fetches only the built delivery URLs — never media.url — with a plain GET, no credentials, no redirects', async () => {
    fetchSpy.mockImplementation(async () => jpegResponse(jpeg()));
    const result = await images.collectReviewImages(product(ids(2)));

    expect(urlsFetched()).toEqual(ids(2).map((id) => images.deliveryUrlFor(id)));
    expect(urlsFetched().join(' ')).not.toContain('evil.example');
    for (const [, init] of fetchSpy.mock.calls) {
      expect(init.method).toBe('GET');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(Object.keys(init.headers)).toEqual(['Accept']);
    }
    expect(result.eligible).toBe(2);
    expect(result.entries).toEqual([
      { position: 0, outcome: 'FETCHED', transient: false },
      { position: 1, outcome: 'FETCHED', transient: false },
    ]);
    expect(result.transientFailure).toBe(false);
    // What will be sent is the STRIPPED JPEG, as base64 — and nothing that names the image.
    expect(result.images).toHaveLength(2);
    const sent = Buffer.from(result.images[0].data, 'base64').toString('latin1');
    expect(sent).not.toContain('GPS-SECRET');
    expect(Object.keys(result.images[0]).sort()).toEqual(['data', 'mimeType', 'position']);
  });

  it('at most four are fetched; the rest are NOT_SENT', async () => {
    fetchSpy.mockImplementation(async () => jpegResponse(jpeg()));
    const result = await images.collectReviewImages(product(ids(6)));
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(result.eligible).toBe(6);
    expect(result.entries.map((entry) => entry.outcome)).toEqual(['FETCHED', 'FETCHED', 'FETCHED', 'FETCHED', 'NOT_SENT', 'NOT_SENT']);
    expect(result.images).toHaveLength(4);
  });

  it('a lower configured limit is honoured', async () => {
    fetchSpy.mockImplementation(async () => jpegResponse(jpeg()));
    const result = await images.collectReviewImages(product(ids(3)), { maxImages: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.entries.map((entry) => entry.outcome)).toEqual(['FETCHED', 'NOT_SENT', 'NOT_SENT']);
  });

  it('an id outside the product folder is never fetched', async () => {
    fetchSpy.mockImplementation(async () => jpegResponse(jpeg()));
    const result = await images.collectReviewImages(product(['marketplace/sellers/documents/gst', 'marketplace/products/ok']));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(urlsFetched()[0]).toContain('marketplace/products/ok');
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'NOT_IN_PRODUCT_FOLDER', transient: false });
  });

  it('a timeout, a network failure or a refused redirect may pass (transient)', async () => {
    for (const error of [new DOMException('aborted', 'AbortError'), new TypeError('fetch failed'), new TypeError('unexpected redirect')]) {
      fetchSpy.mockImplementation(async () => {
        throw error;
      });
      const result = await images.collectReviewImages(product(ids(1)));
      expect(result.entries[0]).toEqual({ position: 0, outcome: 'FETCH_FAILED', transient: true });
      expect(result.transientFailure).toBe(true);
    }
  });

  it('Cloudinary 5xx, 429 and 408 are transient; 404, 403 and 400 are not', async () => {
    for (const [status, transient] of [[500, true], [503, true], [429, true], [408, true], [404, false], [403, false], [400, false], [302, false]]) {
      fetchSpy.mockImplementation(async () => new Response('', { status }));
      const result = await images.collectReviewImages(product(ids(1)));
      expect(result.entries[0]).toEqual({ position: 0, outcome: 'FETCH_FAILED', transient });
    }
  });

  it('not a JPEG — by its type or by its bytes — is UNSUPPORTED', async () => {
    for (const response of [
      () => jpegResponse(jpeg(), { type: 'image/png' }),
      () => jpegResponse(jpeg(), { type: 'text/html' }),
      () => jpegResponse(Buffer.from('<svg/>')),
      () => jpegResponse(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])),
    ]) {
      fetchSpy.mockImplementation(async () => response());
      const result = await images.collectReviewImages(product(ids(1)));
      expect(result.entries[0].outcome).toBe('UNSUPPORTED');
      expect(result.images).toEqual([]);
    }
  });

  it('a body over the per-image limit is cut off from the stream — whatever Content-Length says', async () => {
    let cancelled = false;
    let produced = 0;
    fetchSpy.mockImplementation(async () => {
      const stream = new ReadableStream({
        pull(controller) {
          produced += 256 * 1024;
          controller.enqueue(new Uint8Array(256 * 1024));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '1000' } });
    });
    const result = await images.collectReviewImages(product(ids(1)));
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'TOO_LARGE', transient: false });
    expect(cancelled).toBe(true);
    expect(produced).toBeLessThanOrEqual(AI_REVIEW_IMAGE_LIMITS.maxBytesPerImage + 2 * 256 * 1024);
  });

  it('the total limit applies in display order', async () => {
    const big = Buffer.concat([jpeg(), Buffer.alloc(1_400_000)]);
    // The total counts the bytes RECEIVED: 1.4 MB arrives for each, whatever is left once stripped.
    fetchSpy.mockImplementation(async () => jpegResponse(big));
    const result = await images.collectReviewImages(product(ids(4)));
    expect(result.entries.map((entry) => entry.outcome)).toEqual(['FETCHED', 'FETCHED', 'TOO_LARGE', 'TOO_LARGE']);
    expect(result.images.reduce((sum, image) => sum + Buffer.from(image.data, 'base64').length, 0)).toBeLessThanOrEqual(
      AI_REVIEW_IMAGE_LIMITS.maxBytesTotal,
    );
  });

  it('each fetch carries an abort signal bounded by the per-image and overall limits', async () => {
    fetchSpy.mockImplementation(async (_url, init) => {
      expect(init.signal.aborted).toBe(false);
      return jpegResponse(jpeg());
    });
    await images.collectReviewImages(product(ids(1)));
    expect(AI_REVIEW_IMAGE_LIMITS).toMatchObject({ fetchTimeoutPerImageMs: 5_000, fetchTimeoutTotalMs: 12_000 });
  });
});

/* ========================================================================== *
 * Failing closed: what Cloudinary may refuse, and what is never assumed
 * ========================================================================== */

describe('fail-closed edges', () => {
  const ids = (count) => Array.from({ length: count }, (_, index) => `marketplace/products/p_${index}`);

  it('an IMAGE asset with no public id is never fetched', async () => {
    fetchSpy.mockImplementation(async () => jpegResponse(jpeg()));
    const result = await images.collectReviewImages({
      media: [
        { kind: 'IMAGE', position: 0, url: 'https://evil.example/no-id.jpg' },
        { kind: 'IMAGE', position: 1, publicId: '', url: 'https://evil.example/empty.jpg' },
      ],
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.entries.map((entry) => entry.outcome)).toEqual(['NOT_IN_PRODUCT_FOLDER', 'NOT_IN_PRODUCT_FOLDER']);
    expect(result.images).toEqual([]);
  });

  it('signed URLs required but no key or secret to sign with: not configured — nothing is built, nothing fetched', async () => {
    config.signed = true;
    for (const missing of [{ apiSecret: undefined }, { apiSecret: '' }, { apiKey: undefined }]) {
      Object.assign(config, { apiKey: 'test-cloudinary-key', apiSecret: 'test-cloudinary-secret-not-real' }, missing);
      expect(images.deliveryConfigured()).toBe(false);
      expect(images.deliveryUrlFor('marketplace/products/kettle_1')).toBeNull();
    }
  });

  it('signed mode never falls back to an unsigned URL: a refused signed request is fetched once, and fails', async () => {
    config.signed = true;
    // What Strict Transformations does to a URL it will not serve.
    fetchSpy.mockImplementation(async () => new Response('', { status: 401, headers: { 'x-cld-error': 'Transformation not allowed' } }));
    const result = await images.collectReviewImages(product(ids(1)));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toMatch(/\/image\/upload\/s--[A-Za-z0-9_-]{8}--\//);
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'FETCH_FAILED', transient: false });
  });

  it('an unsigned URL refused by the account (Strict Transformations on) is a permanent failure, not assumed to work', async () => {
    fetchSpy.mockImplementation(async () => new Response('', { status: 401, headers: { 'x-cld-error': 'Transformation not allowed' } }));
    const result = await images.collectReviewImages(product(ids(2)));
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.entries.map((entry) => entry.outcome)).toEqual(['FETCH_FAILED', 'FETCH_FAILED']);
    expect(result.transientFailure).toBe(false);
    expect(result.images).toEqual([]);
  });

  it('a transformation Cloudinary cannot apply (400, with its error header) is a permanent failure', async () => {
    fetchSpy.mockImplementation(async () => new Response('', { status: 400, headers: { 'x-cld-error': 'Invalid transformation' } }));
    const result = await images.collectReviewImages(product(ids(1)));
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'FETCH_FAILED', transient: false });
  });

  it('a 200 with an empty body is UNSUPPORTED, not an image', async () => {
    fetchSpy.mockImplementation(async () => jpegResponse(Buffer.alloc(0)));
    const result = await images.collectReviewImages(product(ids(1)));
    expect(result.entries[0].outcome).toBe('UNSUPPORTED');
  });

  it('a body that breaks off mid-stream may pass (transient)', async () => {
    fetchSpy.mockImplementation(async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff]));
          controller.error(new TypeError('terminated'));
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    });
    const result = await images.collectReviewImages(product(ids(1)));
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'FETCH_FAILED', transient: true });
  });

  it('a request that never answers is abandoned at the per-image limit (a real timer)', async () => {
    fetchSpy.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('aborted', 'AbortError')));
        }),
    );
    const started = Date.now();
    const result = await images.collectReviewImages(product(ids(1)));
    const waited = Date.now() - started;
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'FETCH_FAILED', transient: true });
    expect(waited).toBeGreaterThanOrEqual(AI_REVIEW_IMAGE_LIMITS.fetchTimeoutPerImageMs - 100);
    expect(waited).toBeLessThan(AI_REVIEW_IMAGE_LIMITS.fetchTimeoutTotalMs);
  }, 20_000);
});

/* ========================================================================== *
 * Audit fixes: the whole JPEG is read, bodies are bounded, nothing is "checked" here
 * ========================================================================== */

describe('the whole JPEG is walked, to its end marker', () => {
  const head = () =>
    Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
      frame(200, 120),
    ]);
  const scan = (bytes) => Buffer.concat([segment(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0])), Buffer.from(bytes)]);
  const EOI = Buffer.from([0xff, 0xd9]);

  it('metadata BETWEEN scans (a progressive JPEG) is stripped too', () => {
    const file = Buffer.concat([
      head(),
      scan([0x11, 0x22]),
      segment(0xe1, Buffer.from('Exif\0\0LATE-GPS-SECRET', 'latin1')),
      segment(0xfe, Buffer.from('LATE-COMMENT-SECRET', 'latin1')),
      segment(0xed, Buffer.from('Photoshop 3.0\0LATE-IPTC-SECRET', 'latin1')),
      scan([0x33, 0x44]),
      EOI,
    ]);
    const result = images.inspectJpeg(file);
    expect(result).toMatchObject({ ok: true, width: 200, height: 120 });
    const text = result.data.toString('latin1');
    for (const secret of ['LATE-GPS-SECRET', 'LATE-COMMENT-SECRET', 'LATE-IPTC-SECRET']) expect(text).not.toContain(secret);
    // Both scans survive, in order.
    expect(result.data.indexOf(Buffer.from([0x11, 0x22]))).toBeLessThan(result.data.indexOf(Buffer.from([0x33, 0x44])));
    expect(images.inspectJpeg(result.data)).toMatchObject({ ok: true });
  });

  it('byte stuffing and restart markers inside a scan are image data, kept as they are', () => {
    const data = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd7, 0x78];
    const result = images.inspectJpeg(Buffer.concat([head(), scan(data), EOI]));
    expect(result.ok).toBe(true);
    expect(result.data.includes(Buffer.from(data))).toBe(true);
  });

  it('a scan with no end marker is truncated: UNSUPPORTED', () => {
    expect(images.inspectJpeg(Buffer.concat([head(), scan([0x12, 0x34, 0x56])]))).toEqual({ ok: false, outcome: 'UNSUPPORTED' });
  });

  it('anything after the end marker is not part of the image, and is not sent', () => {
    const result = images.inspectJpeg(Buffer.concat([head(), scan([0x12]), EOI, Buffer.from('TRAILING-SECRET-PAYLOAD', 'latin1')]));
    expect(result.ok).toBe(true);
    expect(result.data.toString('latin1')).not.toContain('TRAILING-SECRET');
    expect(result.data.subarray(-2)).toEqual(EOI);
  });
});

describe('bodies are bounded, and nothing is "checked" by the fetcher', () => {
  const ids = (count) => Array.from({ length: count }, (_, index) => `marketplace/products/p_${index}`);

  it('a 200 with no body at all is UNSUPPORTED — not TOO_LARGE', async () => {
    fetchSpy.mockImplementation(async () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } }));
    const result = await images.collectReviewImages(product(ids(1)));
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'UNSUPPORTED', transient: false });
  });

  it('an announced Content-Length over the limit is refused before a byte is read', async () => {
    let pulled = 0;
    let cancelled = false;
    fetchSpy.mockImplementation(async () => {
      const stream = new ReadableStream({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(1024));
        },
        cancel() {
          cancelled = true;
        },
      }, { highWaterMark: 0 });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'content-length': String(AI_REVIEW_IMAGE_LIMITS.maxBytesPerImage + 1) },
      });
    });
    const result = await images.collectReviewImages(product(ids(1)));
    expect(result.entries[0]).toEqual({ position: 0, outcome: 'TOO_LARGE', transient: false });
    expect(cancelled).toBe(true);
    expect(pulled).toBe(0);
  });

  it('the fetcher never reports an image CHECKED: fetched images are FETCHED, until the provider answers', async () => {
    fetchSpy.mockImplementation(async (url) =>
      String(url).endsWith('p_1') ? new Response('', { status: 404 }) : jpegResponse(jpeg()),
    );
    const result = await images.collectReviewImages(product(ids(6)));
    expect(result.entries.map((entry) => entry.outcome)).toEqual(['FETCHED', 'FETCH_FAILED', 'FETCHED', 'FETCHED', 'NOT_SENT', 'NOT_SENT']);
    expect(result.entries.some((entry) => entry.outcome === 'CHECKED')).toBe(false);
    expect(images.FETCHED).toBe('FETCHED');
  });
});
