import { trackingSteps } from '../../src/features/orders/trackingSteps.js';
import { statusLabel } from '../../src/features/orders/orderStatus.js';

/**
 * A customer follows a shipped order on its tracking card.
 *
 * WHAT IS WATCHED (in the browser): sign in → Orders → the order → its "Order
 * Tracking" card: the current status, every step done, current or not reached
 * yet, each step's time, and the full status history.
 *
 * WHAT IS ARRANGED FIRST (through the real API, not the screen): one order that
 * has actually travelled — placed by the customer as cash on delivery, then
 * processed, made ready and shipped by its seller through the seller's own
 * fulfilment endpoints. Those are the seller's actions, not the customer's, so
 * they are set up rather than watched; nothing writes a status directly. The
 * Playwright tracking spec moves its order the same way.
 *
 * WHAT THE PAGE IS CHECKED AGAINST: the customer order API's own answer for
 * that order, run through the application's own `trackingSteps` and
 * `statusLabel` — the functions the card itself uses. So the spec expects
 * whatever the order really says, and invents no step, label or time.
 *
 * All of it in the isolated in-memory stack. `after` switches cash on delivery
 * off again and puts the product's stock back.
 */

const API = '/api/v1';

const stack = () => cy.readFile('test-results/e2e-state.json');
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

const tokenFor = (role) =>
  stack().then(({ accounts, password }) =>
    cy.request('POST', `${API}/auth/login`, { email: accounts[role], password }).its('body.data.accessToken'),
  );

/** Sign that session out and drop its cookie, so the next step starts clean. */
const endApiSession = () => {
  cy.request('POST', `${API}/auth/logout`);
  cy.clearCookies();
};

describe('customer order tracking', () => {
  // Set in `before`, read by the test and by `after`. Plain variables, because
  // Cypress clears aliases between a hook and the test that follows it.
  let vendorToken;
  let customerToken;
  let product;
  let order;

  before(() => {
    // Cash on delivery: the order path that contacts no payment provider.
    tokenFor('admin').then((adminToken) => {
      cy.request({
        method: 'PATCH',
        url: `${API}/admin/settings`,
        headers: bearer(adminToken),
        body: { cod: { enabled: true, maxOrderAmount: null } },
      })
        .its('status')
        .should('eq', 200);
    });
    endApiSession();

    // A tracked retail product the seeded seller owns, with stock to sell.
    tokenFor('vendor').then((token) => {
      vendorToken = token;
      cy.request(`${API}/catalog/home`).then(({ body: home }) => {
        cy.request({ url: `${API}/vendor/inventory?limit=100`, headers: bearer(vendorToken) }).then(({ body: stock }) => {
          const owned = new Map(stock.data.filter((row) => row.product).map((row) => [row.product.id, row]));
          const found = home.data.newArrivals.find((item) => {
            const row = owned.get(item.id);
            return row && row.mode === 'SHARED' && row.trackInventory;
          });
          expect(found, 'no tracked retail product owned by the seeded seller').to.not.equal(undefined);
          const bucket = owned.get(found.id).buckets.ALL;
          product = { id: found.id, name: found.name, onHand: bucket.onHand };
          cy.request({
            method: 'POST',
            url: `${API}/vendor/inventory/${product.id}/adjust`,
            headers: bearer(vendorToken),
            body: { setTo: bucket.reserved + 20, reason: 'Cypress tracking check' },
          })
            .its('status')
            .should('eq', 200);
        });
      });
    });
    endApiSession();

    // The customer places it: one unit, their default address, cash on delivery.
    tokenFor('customer').then((token) => {
      customerToken = token;
      const asCustomer = (options) => cy.request({ ...options, headers: bearer(customerToken) });
      asCustomer({ method: 'DELETE', url: `${API}/customer/cart` });
      cy.then(() => {
        asCustomer({ method: 'POST', url: `${API}/customer/cart/items`, body: { productId: product.id, quantity: 1 } })
          .its('status')
          .should('eq', 201);
      });
      asCustomer({ url: `${API}/customer/addresses` }).then(({ body }) => {
        const address = body.data.addresses.find((entry) => entry.isDefault) ?? body.data.addresses[0];
        expect(address, 'the seeded customer has no delivery address').to.not.equal(undefined);
        asCustomer({ method: 'POST', url: `${API}/customer/orders`, body: { shippingAddressId: address.id } }).then(
          ({ status, body: placed }) => {
            expect(status, 'the order was not placed').to.eq(201);
            order = { id: placed.data.order.id, orderNumber: placed.data.order.orderNumber };
            asCustomer({ method: 'POST', url: `${API}/customer/orders/${order.id}/cod` })
              .its('status')
              .should('eq', 200);
          },
        );
      });
    });
    endApiSession();

    // Its seller fulfils it through the seller's own endpoints, up to shipped.
    cy.then(() => {
      const { id } = order;
      const asSeller = (path, body = {}) =>
        cy.request({ method: 'POST', url: `${API}/vendor/b2b/orders/${id}${path}`, headers: bearer(vendorToken), body });
      asSeller('/process').its('status').should('be.lessThan', 300);
      asSeller('/ready-to-ship').its('status').should('be.lessThan', 300);
      asSeller('/shipments', { idempotencyKey: `cy-track-${id}` }).then(({ status, body }) => {
        expect(status).to.be.lessThan(300);
        asSeller(`/shipments/${body.data.shipment.id}/ship`, {
          carrier: 'Test Courier',
          trackingReference: `CY-${id.slice(-6)}`,
        })
          .its('status')
          .should('be.lessThan', 300);
      });
    });
    endApiSession();
  });

  after(() => {
    tokenFor('admin').then((adminToken) => {
      cy.request({
        method: 'PATCH',
        url: `${API}/admin/settings`,
        headers: bearer(adminToken),
        body: { cod: { enabled: false, maxOrderAmount: null } },
      });
    });
    endApiSession();
    tokenFor('vendor').then((token) => {
      // Nothing to put back if the setup never got as far as choosing a product.
      if (!product) return;
      cy.request({ url: `${API}/vendor/inventory/${product.id}`, headers: bearer(token) }).then(({ body }) => {
        const { reserved } = body.data.inventory.buckets.ALL;
        cy.request({
          method: 'POST',
          url: `${API}/vendor/inventory/${product.id}/adjust`,
          headers: bearer(token),
          body: { setTo: Math.max(product.onHand, reserved), reason: 'Cypress tracking check — restore' },
        });
      });
    });
    endApiSession();
  });

  it('shows where a shipped order is, step by step, from its own history', () => {
    // Sign in through the real form.
    stack().then(({ accounts, password }) => {
      cy.visit('/login');
      cy.get('form input[name="email"]').type(accounts.customer);
      cy.get('form input[name="password"]').type(password, { log: false });
      cy.get('form').contains('button', /^sign in$/i).click();
      cy.location('pathname').should('not.eq', '/login');
    });

    // Orders, from the header — and the order is listed there.
    cy.get('header').contains('a', /^Orders$/).click();
    cy.location('pathname').should('eq', '/orders');
    cy.then(() => {
      const { id, orderNumber } = order;
      cy.get(`main [aria-label="View order ${orderNumber}"]`).click();
      cy.location('pathname').should('eq', `/orders/${id}`);
      cy.get('main h1').should('have.text', orderNumber);
    });
    cy.shouldShowNoAppError();

    // What the order really says right now, from the customer order API.
    cy.then(() => {
      cy.request({ url: `${API}/customer/orders/${order.id}`, headers: bearer(customerToken) }).then(({ body }) => {
        expect(body.data.order.status, 'the arranged order did not reach Shipped').to.eq('SHIPPED');
        cy.wrap(body.data.order).as('apiOrder');
      });
    });

    cy.get('@apiOrder').then((apiOrder) => {
      const expected = trackingSteps(apiOrder);
      const STATE = { complete: 'completed', current: 'current status', upcoming: 'not reached yet' };

      // The card and its current-status badge.
      cy.get('main').contains('h2', 'Order Tracking').should('be.visible');
      cy.get('main')
        .contains('span', /^Current Status$/)
        .next()
        .should('have.text', statusLabel(apiOrder.status));

      // Every step: its label, whether it is done, current or ahead, and its time.
      cy.get('main ol[aria-label="Order progress"]')
        .scrollIntoView()
        .should('be.visible')
        .children('li')
        .should('have.length', expected.length)
        .each(($li, index) => {
          const step = expected[index];
          const title = $li.find('p').first();
          expect(title.contents().first().text().trim(), `step ${index + 1}`).to.eq(statusLabel(step.status));
          expect(title.find('.sr-only').text().replace('—', '').trim(), `${step.status} state`).to.eq(STATE[step.state]);
          expect($li.attr('aria-current') === 'step', `${step.status} marked current`).to.eq(step.state === 'current');
          const time = $li.find('time').attr('datetime') ?? null;
          const recorded = step.at ? new Date(step.at).toISOString() : null;
          expect(time, `${step.status}: only a time the order's history recorded`).to.eq(recorded);
        });

      // Exactly one step is current: Shipped.
      cy.get('main ol[aria-label="Order progress"] > li[aria-current="step"]')
        .should('have.length', 1)
        .and('contain.text', statusLabel('SHIPPED'));

      // The full history opens, with one line per entry the order recorded.
      cy.get('main').contains('summary', 'Full status history').as('historyToggle').click();
      // `have.attr` hands on the attribute's value, not the element, so the
      // open check ends its chain and the list is found from a fresh query.
      cy.get('@historyToggle').parent('details').should('have.attr', 'open');
      cy.get('@historyToggle')
        .parent('details')
        .find('> ol > li')
        .should('have.length', apiOrder.timeline.length);
    });

    cy.shouldShowNoAppError();
  });
});
