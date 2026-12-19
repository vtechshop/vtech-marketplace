/**
 * A stand-in for Shiprocket's API, answering the documented requests with the
 * documented response shapes (apidocs.shiprocket.in). It records every call so
 * a test can assert exactly what was sent — including that no request carried
 * anything it should not.
 *
 * Use as a `fetch` replacement. Requests to any other host are passed to
 * `passthrough` (the real fetch), so nothing else in the app is affected.
 */
export const SR_BASE = 'https://apiv2.shiprocket.in/v1/external';

export function createFakeShiprocket({
  email = 'api-user@seller.test',
  password = 'Sr-Api-Pass-1',
  pickupLocations = ['Warehouse A'],
  passthrough = null,
} = {}) {
  const state = {
    calls: [],
    orders: new Map(), // channel order_id -> { id, shipmentId, awb, courier }
    nextOrderId: 900001,
    nextShipmentId: 800001,
    tokensIssued: 0,
    fail: { login: false, create: null, awb: null, network: false },
  };

  const json = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  async function fetchImpl(input, init = {}) {
    const url = String(input);
    if (!url.startsWith(SR_BASE)) {
      if (passthrough) return passthrough(input, init);
      throw new Error(`unexpected fetch to ${url}`);
    }
    const path = url.slice(SR_BASE.length + 1);
    const method = init.method ?? 'GET';
    const headers = init.headers ?? {};
    const body = init.body ? JSON.parse(init.body) : undefined;
    state.calls.push({ method, path, body, authorization: headers.Authorization ?? null });

    if (state.fail.network) throw new TypeError('fetch failed');

    if (path === 'auth/login' && method === 'POST') {
      if (state.fail.login || body?.email !== email || body?.password !== password) {
        return json(401, { message: 'Invalid email and password combination', status_code: 401 });
      }
      state.tokensIssued += 1;
      return json(200, { token: `jwt-token-${state.tokensIssued}`, email, first_name: 'API' });
    }

    if (!String(headers.Authorization ?? '').startsWith('Bearer jwt-token-')) {
      return json(401, { message: 'Token has expired', status_code: 401 });
    }

    if (path === 'settings/company/pickup' && method === 'GET') {
      return json(200, {
        data: {
          shipping_address: pickupLocations.map((name, index) => ({
            id: 4984500 + index,
            pickup_location: name,
            city: 'Gurgaon',
            pin_code: '122003',
          })),
          allow_more: 'true',
        },
      });
    }

    if (path.startsWith('orders?search=') && method === 'GET') {
      const reference = decodeURIComponent(path.slice('orders?search='.length));
      const order = state.orders.get(reference);
      return json(200, {
        data: order
          ? [
              {
                id: order.id,
                channel_order_id: reference,
                status: 'NEW',
                shipments: [{ id: order.shipmentId, awb: order.awb ?? '', courier: order.courier ?? '' }],
              },
            ]
          : [],
      });
    }

    if (path === 'orders/create/adhoc' && method === 'POST') {
      if (state.fail.create) return json(state.fail.create.status, state.fail.create.body);
      if (state.orders.has(body.order_id)) {
        return json(422, { message: 'Order Id already exists', status_code: 422 });
      }
      const order = { id: state.nextOrderId++, shipmentId: state.nextShipmentId++, awb: null, courier: null };
      state.orders.set(body.order_id, order);
      return json(200, {
        order_id: order.id,
        shipment_id: order.shipmentId,
        status: 'NEW',
        status_code: 1,
        awb_code: null,
        courier_company_id: null,
        courier_name: null,
      });
    }

    if (path === 'courier/assign/awb' && method === 'POST') {
      if (state.fail.awb) {
        const failure = state.fail.awb;
        if (failure.once) state.fail.awb = null;
        return json(failure.status, failure.body);
      }
      const entry = [...state.orders.values()].find((order) => order.shipmentId === body.shipment_id);
      if (!entry) return json(400, { message: 'Invalid shipment id', status_code: 400 });
      entry.awb = `SRAWB${entry.shipmentId}`;
      entry.courier = 'Xpressbees 1kg';
      return json(200, {
        awb_assign_status: 1,
        response: {
          data: {
            courier_company_id: 142,
            awb_code: entry.awb,
            order_id: entry.id,
            shipment_id: entry.shipmentId,
            courier_name: entry.courier,
          },
        },
      });
    }

    if (path === 'courier/generate/pickup' && method === 'POST') {
      return json(200, {
        pickup_status: 1,
        response: { pickup_scheduled_date: '2026-12-19 12:00:00', status: 3 },
      });
    }

    return json(404, { message: '404 Not Found', status_code: 404 });
  }

  return { fetchImpl, state, credentials: { email, password } };
}
