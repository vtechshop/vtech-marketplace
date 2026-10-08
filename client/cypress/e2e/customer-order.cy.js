/**
 * A customer places a real order, paid by cash on delivery.
 *
 * Home → a product → the cart → checkout → Place order → choose Cash on
 * Delivery → the confirmation, the order page, the order history and an empty
 * cart. One isolated test order is created; nothing after that is done to it —
 * no cancellation, no refund, no cash recorded.
 *
 * WHY CASH ON DELIVERY
 * --------------------
 * It is the one path that contacts no payment provider at all: the server
 * confirms the order and leaves the money due. An online payment would open an
 * attempt with the payment provider (a mock in this stack, but still the
 * gateway path). The spec does not bypass anything to get here — COD is a real
 * option the platform offers when an administrator switches it on.
 *
 * COD is off by default, so `before` switches it on through the real admin
 * settings API — in the isolated in-memory database the stack started — and
 * `after` switches it off again, the state every other spec expects. The
 * Playwright COD spec does the same.
 */

const API = '/api/v1';

const stack = () => cy.readFile('test-results/e2e-state.json');

/** An access token for a seeded role, through the real login endpoint. */
const tokenFor = (role) =>
  stack().then(({ accounts, password }) =>
    cy.request('POST', `${API}/auth/login`, { email: accounts[role], password }).its('body.data.accessToken'),
  );

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

/** Turn cash on delivery on or off, as an administrator. */
const setCod = (enabled) =>
  tokenFor('admin').then((token) => {
    cy.request({
      method: 'PATCH',
      url: `${API}/admin/settings`,
      headers: bearer(token),
      body: { cod: { enabled, maxOrderAmount: null } },
    })
      .its('status')
      .should('eq', 200);
  });

describe('customer order creation (cash on delivery)', () => {
  before(() => {
    setCod(true);
    // The admin login set a session cookie; start the customer's run without it.
    cy.request('POST', `${API}/auth/logout`);
    cy.clearCookies();
  });

  after(() => {
    setCod(false);
    cy.request('POST', `${API}/auth/logout`);
    cy.clearCookies();
  });

  beforeEach(() => {
    // The same clean start as the checkout spec: an empty cart, then no session.
    tokenFor('customer').then((token) => {
      cy.request({ method: 'DELETE', url: `${API}/customer/cart`, headers: bearer(token) })
        .its('status')
        .should('be.oneOf', [200, 204]);
    });
    cy.request('POST', `${API}/auth/logout`);
    cy.clearCookies();

    // Sign in through the real form.
    stack().then(({ accounts, password }) => {
      cy.visit('/login');
      cy.get('form input[name="email"]').type(accounts.customer);
      cy.get('form input[name="password"]').type(password, { log: false });
      cy.get('form').contains('button', /^sign in$/i).click();
      cy.location('pathname').should('not.eq', '/login');
    });
  });

  it('places an order, confirms it as cash on delivery, and finds it in the order history', () => {
    cy.intercept('POST', `${API}/customer/cart/items`).as('addToCart');
    cy.intercept('POST', `${API}/customer/orders`).as('placeOrder');
    cy.intercept('POST', `${API}/customer/orders/*/cod`).as('confirmCod');

    // 1–3. A product from the home page.
    cy.visit('/');
    cy.get('main section')
      .first()
      .find('a[href^="/products/"]')
      .first()
      .then(($card) => {
        const href = $card.attr('href');
        cy.wrap($card).click();
        cy.location('pathname').should('eq', href);
      });
    cy.get('main h1')
      .invoke('text')
      .then((text) => text.trim())
      .should('not.be.empty')
      .as('productName');

    // 4. The product's own minimum quantity — valid by definition, and it
    //    takes no more stock than the order needs.
    cy.get('main').then(($main) => {
      const match = /sells in minimums of (\d+)/i.exec($main.text());
      cy.wrap(match ? Number(match[1]) : 1).as('quantity');
    });
    cy.get('@quantity').then((quantity) => {
      cy.get('main').contains('label', /^\s*Quantity/).find('input[type="number"]').as('quantityBox');
      cy.get('@quantityBox').clear().type(String(quantity));
      cy.get('main').contains('button', /^add to cart$/i).should('be.enabled').click();
      cy.wait('@addToCart').then(({ request, response }) => {
        expect(response.statusCode, 'the cart refused the item').to.eq(201);
        expect(request.body.quantity).to.eq(quantity);
      });
    });

    // 5. The cart holds exactly that.
    cy.get('header').contains('button', /cart/i).click();
    cy.location('pathname').should('eq', '/cart');
    cy.get('@productName').then((name) => {
      cy.get('@quantity').then((quantity) => {
        cy.get(`main input[aria-label="Quantity for ${name}"]`).should('have.value', String(quantity));
      });
    });

    // 6–7. Checkout, with a delivery address and an order summary.
    cy.get('main').contains('button', /^proceed to checkout$/i).click();
    cy.location('pathname').should('eq', '/checkout');
    cy.get('main').contains('Delivery address').should('be.visible');
    cy.get('main').contains('Order summary').should('be.visible');
    cy.get('@productName').then((name) => cy.get('main').contains(name).should('be.visible'));

    // 9–10. Place the order: the server creates it, awaiting payment.
    cy.get('main').contains('button', /^place order$/i).should('be.enabled').click();
    cy.wait('@placeOrder').then(({ response }) => {
      expect(response.statusCode, 'the order was not created').to.eq(201);
      const { order } = response.body.data;
      expect(order.id, 'no order id').to.match(/^[0-9a-f]{24}$/);
      expect(order.orderNumber, 'no order number').to.be.a('string').and.have.length.greaterThan(0);
      expect(order.status).to.eq('PAYMENT_PENDING');
      cy.wrap(order.id).as('orderId');
      cy.wrap(order.orderNumber).as('orderNumber');
      cy.log(`order ${order.orderNumber} (${order.id})`);
      // Kept with the run's other evidence (git-ignored), so a run can say which order it made.
      cy.writeFile('test-results/cypress/last-order.json', { id: order.id, orderNumber: order.orderNumber });
    });

    // 8. The payment page: choose Cash on Delivery — no gateway is contacted.
    cy.get('@orderId').then((orderId) => cy.location('pathname').should('eq', `/orders/${orderId}/pay`));
    cy.get('main').contains('label', 'Cash on Delivery').find('input[type="radio"]').check();
    cy.get('main').contains('button', /^continue$/i).should('be.enabled').click();
    cy.wait('@confirmCod').its('response.statusCode').should('eq', 200);

    // 11–13. The confirmation: the order number, confirmed, cash due.
    cy.get('@orderNumber').then((orderNumber) => {
      cy.get('main').contains('Order confirmed').should('be.visible');
      cy.get('main').contains(`Order ${orderNumber} is confirmed`).should('be.visible');
    });
    cy.get('main').contains('Cash on Delivery').should('be.visible');
    cy.get('main').contains('Due on delivery').should('be.visible');
    cy.shouldShowNoAppError();

    // The order's own page says the same.
    cy.get('main').contains('button', /^view your order$/i).click();
    cy.get('@orderId').then((orderId) => cy.location('pathname').should('eq', `/orders/${orderId}`));
    cy.get('@orderNumber').then((orderNumber) => {
      cy.get('main h1').should('have.text', orderNumber);
    });
    cy.get('main').contains('Confirmed').should('be.visible');
    cy.get('main').contains('Due on delivery').should('be.visible');
    cy.get('@productName').then((name) => cy.get('main').contains(name).should('be.visible'));

    // 14. And it is in the customer's order history.
    cy.visit('/orders');
    cy.get('@orderNumber').then((orderNumber) => {
      cy.get(`main [aria-label="View order ${orderNumber}"]`).should('exist');
      cy.get('main').contains(orderNumber).should('be.visible');
    });

    // 15. The cart was emptied by the order.
    cy.visit('/cart');
    cy.get('main').contains('Your cart is empty').should('be.visible');
    cy.get('main input[aria-label^="Quantity for "]').should('not.exist');
    cy.shouldShowNoAppError();
  });
});
