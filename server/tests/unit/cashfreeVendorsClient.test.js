import { describe, it, expect, vi, afterEach } from 'vitest';
import { getVendor, createVendor, updateVendor, VENDOR_OUTCOME } from '../../src/services/easySplit/cashfreeVendors.client.js';
import { mapGatewayStatus } from '../../src/services/easySplitVendor.service.js';

const SANDBOX = 'https://sandbox.cashfree.com/pg';
const ACCOUNT = '123456789012';

afterEach(() => vi.restoreAllMocks());

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const mockFetch = (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl);

const body = {
  vendor_id: 'vtv_65f0c0ffee0c0ffee0c0ffe1',
  status: 'ACTIVE',
  name: 'Asha Traders',
  email: 'a@example.test',
  phone: '9876543210',
  bank: { account_number: ACCOUNT, account_holder: 'Asha Rao', ifsc: 'HDFC0001234' },
  kyc_details: { account_type: 'BUSINESS', business_type: 'Retail', pan: 'ABCDE1234F' },
};

describe('getVendor', () => {
  it('reads only status and remarks — never the echoed account number', async () => {
    const fetch = mockFetch(async () =>
      json(200, { vendor_id: body.vendor_id, status: 'IN_BENE_CREATION', remarks: 'Verifying', bank: { account_number: ACCOUNT } }),
    );
    const result = await getVendor(body.vendor_id);
    expect(result).toEqual({ outcome: VENDOR_OUTCOME.FOUND, status: 'IN_BENE_CREATION', remarks: 'Verifying' });
    expect(JSON.stringify(result)).not.toContain(ACCOUNT);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${SANDBOX}/easy-split/vendors/${body.vendor_id}`);
    expect(init.headers['x-client-id']).toBe('cf-test-client-id');
    expect(init.headers['x-api-version']).toBe('2025-01-01');
  });

  it('recognises an unknown vendor (404, or 400 "vendor does not exist")', async () => {
    mockFetch(async () => json(404, {}));
    expect(await getVendor('vtv_x')).toEqual({ outcome: VENDOR_OUTCOME.NOT_FOUND });
    vi.restoreAllMocks();
    mockFetch(async () => json(400, { message: 'vendor does not exist', code: 'api_request_failed' }));
    expect(await getVendor('vtv_x')).toEqual({ outcome: VENDOR_OUTCOME.NOT_FOUND });
  });

  it('treats an outage or an answer without a status as unknown', async () => {
    mockFetch(async () => json(503, {}));
    expect((await getVendor('vtv_x')).outcome).toBe(VENDOR_OUTCOME.UNKNOWN);
    vi.restoreAllMocks();
    mockFetch(async () => json(200, {}));
    expect((await getVendor('vtv_x')).outcome).toBe(VENDOR_OUTCOME.UNKNOWN);
    vi.restoreAllMocks();
    mockFetch(async () => json(401, { message: 'authentication failed' }));
    expect((await getVendor('vtv_x')).outcome).toBe(VENDOR_OUTCOME.UNKNOWN);
  });
});

describe('createVendor / updateVendor', () => {
  it('POSTs the full body once (no retries) and reports Cashfree status', async () => {
    const fetch = mockFetch(async () => json(200, { vendor_id: body.vendor_id, status: 'IN_BENE_CREATION' }));
    expect(await createVendor(body)).toMatchObject({ outcome: VENDOR_OUTCOME.ACCEPTED, status: 'IN_BENE_CREATION' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${SANDBOX}/easy-split/vendors`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual(body);
  });

  it('reports a 4xx as REJECTED with Cashfree\'s reason, and a 5xx as UNKNOWN without retrying', async () => {
    mockFetch(async () => json(400, { message: 'kyc_details.pan_missing' }));
    expect(await createVendor(body)).toEqual({ outcome: VENDOR_OUTCOME.REJECTED, message: 'kyc_details.pan_missing' });
    vi.restoreAllMocks();
    const fetch = mockFetch(async () => json(502, {}));
    expect((await createVendor(body)).outcome).toBe(VENDOR_OUTCOME.UNKNOWN);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('PATCHes the vendor by id, without the id in the body', async () => {
    const fetch = mockFetch(async () => json(200, { status: 'IN_BENE_CREATION' }));
    await updateVendor(body.vendor_id, body);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${SANDBOX}/easy-split/vendors/${body.vendor_id}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body).vendor_id).toBeUndefined();
  });

  it('never lets the client secret into a rejection message', async () => {
    mockFetch(async () => json(400, { message: 'bad secret cashfree-test-client-secret here' }));
    const result = await createVendor(body);
    expect(result.message).not.toContain('cashfree-test-client-secret');
  });
});

describe('status mapping', () => {
  it('is eligible only on ACTIVE; unknown words stay pending', () => {
    expect(mapGatewayStatus('ACTIVE')).toBe('ACTIVE');
    expect(mapGatewayStatus('IN_BENE_CREATION')).toBe('PENDING');
    expect(mapGatewayStatus('SOMETHING_NEW')).toBe('PENDING');
    expect(mapGatewayStatus(null)).toBe('PENDING');
    expect(mapGatewayStatus('ACTION_REQUIRED')).toBe('REJECTED');
    expect(mapGatewayStatus('BLOCKED')).toBe('REJECTED');
    expect(mapGatewayStatus('DELETED')).toBe('REJECTED');
  });
});
