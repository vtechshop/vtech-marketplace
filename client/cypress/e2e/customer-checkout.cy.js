/**
 * The customer's purchase journey, up to the last reversible step.
 *
 * Home → a product → a chosen quantity → Add to cart → the cart → checkout.
 * It stops at the checkout page with "Place order" ready, and never presses
 * it: placing an order reserves stock, and paying moves money.
 *
 * Runs against the isolated stack (`cypress/run-stack.mjs`): the seeded
 * customer account, the seeded catalogue, and the real API with its rules in
 * place. Nothing is stubbed. The product is whichever one the home page shows
 * first, so the spec depends on no product name.
 */

const API = '/api/v1';

/** The seeded accounts and password, written by the stack when it started. */
const stack = () => cy.readFile('test-results/e2e-state.json');

describe('customer purchase journey', () => {
  beforeEach(() => {
    /**
     * Start from an empty cart, through the real cart endpoint, as the customer.
     *
     * The stack is fresh on every headless run, but the interactive runner
     * re-runs a spec against the same stack; without this a second run would
     * find the first run's items and add to them.
     */
    stack().then(({ accounts, password }) => {
      cy.request('POST', `${API}/auth/login`, { email: accounts.customer, password })
        .its('body.data.accessToken')
        .then((token) => {
          cy.request({
            method: 'DELETE',
            url: `${API}/customer/cart`,
            headers: { Authorization: `Bearer ${token}` },
          })
            .its('status')
            .should('be.oneOf', [200, 204]);
        });
      /**
       * End that session before signing in through the form. The login above
       * set the real refresh cookie, and with it the app would correctly
       * restore the session and send /login straight on to the dashboard.
       */
      cy.request('POST', `${API}/auth/logout`);
      cy.clearCookies();
    });

    // Sign in the way a customer does: the real form.
    stack().then(({ accounts, password }) => {
      cy.visit('/login');
      cy.get('form input[name="email"]').type(accounts.customer);
      cy.get('form input[name="password"]').type(password, { log: false });
      cy.get('form').contains('button', /^sign in$/i).click();
      cy.location('pathname').should('not.eq', '/login');
    });
  });

  it('takes a product from the home page to the checkout, without placing the order', () => {
    cy.intercept('POST', `${API}/customer/cart/items`).as('addToCart');
    cy.intercept('GET', `${API}/customer/orders/checkout-summary*`).as('checkoutSummary');

    // 1–3. From the home page to a product, and its page loads.
    cy.visit('/');
    cy.get('main h1').should('contain.text', 'Find it, add it to your cart');
    cy.get('main section')
      .first()
      .find('a[href^="/products/"]')
      .first()
      .then(($card) => {
        const href = $card.attr('href');
        cy.wrap($card).click();
        cy.location('pathname').should('eq', href);
      });
    cy.shouldShowNoAppError();

    cy.get('main h1')
      .invoke('text')
      .then((text) => text.trim())
      .should('not.be.empty')
      .as('productName');

    /**
     * 4. A valid quantity: one above the product's own minimum.
     *
     * The page states a minimum only when it is above one; read it from there
     * rather than assuming, so a product sold in multiples still gets a
     * quantity the server will accept.
     */
    cy.get('main').then(($main) => {
      const match = /sells in minimums of (\d+)/i.exec($main.text());
      const minimum = match ? Number(match[1]) : 1;
      cy.wrap(minimum + 1).as('quantity');
    });

    cy.get('@quantity').then((quantity) => {
      // The box is labelled by the "Quantity" label that wraps it.
      cy.get('main').contains('label', /^\s*Quantity/).find('input[type="number"]').as('quantityBox');
      cy.get('@quantityBox').clear().type(String(quantity));
      cy.get('@quantityBox').should('have.value', String(quantity)).and('not.have.attr', 'aria-invalid', 'true');

      // 5. Add to cart: the server accepts it, with exactly that quantity.
      cy.get('main').contains('button', /^add to cart$/i).should('be.enabled').click();
      cy.wait('@addToCart').then(({ request, response }) => {
        expect(response.statusCode, 'the cart refused the item').to.eq(201);
        expect(request.body.quantity).to.eq(quantity);
      });
      cy.get('main').contains(/added to your cart/i).should('be.visible');
    });

    // 6. Open the cart from the header.
    cy.get('header').contains('button', /cart/i).click();
    cy.location('pathname').should('eq', '/cart');
    cy.get('main h1').should('contain.text', 'Your cart');
    cy.shouldShowNoAppError();

    // 7–8. The product is in it, with the quantity chosen, and nothing else.
    cy.get('@productName').then((name) => {
      cy.get('@quantity').then((quantity) => {
        cy.get(`main input[aria-label="Quantity for ${name}"]`).should('have.value', String(quantity));
        cy.get('main input[aria-label^="Quantity for "]').should('have.length', 1);
        cy.get('main').contains(`Items (${quantity})`).should('be.visible');
      });
    });

    // 9–10. On to checkout, which loads its summary from the server.
    cy.get('main').contains('button', /^proceed to checkout$/i).should('be.enabled').click();
    cy.location('pathname').should('eq', '/checkout');
    cy.wait('@checkoutSummary').its('response.statusCode').should('eq', 200);
    cy.get('main h1').should('contain.text', 'Checkout');
    cy.get('main').contains('Delivery address').should('be.visible');
    cy.get('main').contains('Order summary').should('be.visible');
    cy.get('@productName').then((name) => {
      cy.get('main').contains(name).should('be.visible');
    });
    cy.shouldShowNoAppError();

    // 11–12. Ready to place the order — and deliberately not placed.
    cy.get('main').contains('button', /^place order$/i).should('be.visible').and('be.enabled');
    cy.location('pathname').should('eq', '/checkout');
  });
});
