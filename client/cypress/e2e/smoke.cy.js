/**
 * Cypress smoke: can Cypress drive the real local application?
 *
 * One journey against the isolated stack (see `cypress/run-stack.mjs`): the
 * home page, then a category from it, then a product from that listing. It
 * checks headings, addresses and that no error page appears — not styling.
 * The full journeys are the Playwright suite's.
 */
describe('storefront smoke', () => {
  it('loads the home page, opens a category and then a product', () => {
    // 1. The home page loads, with its own heading.
    cy.visit('/');
    cy.get('main h1').should('contain.text', 'Find it, add it to your cart');
    cy.shouldShowNoAppError();

    // 2. A category tile from the home page opens the listing filtered to it.
    cy.get('main')
      .contains('h2', 'Shop by category')
      .closest('section')
      .find('a[href^="/products?category="]')
      .first()
      .click();
    cy.location('pathname').should('eq', '/products');
    cy.location('search').should('match', /category=/);
    cy.shouldShowNoAppError();

    // 3. A product from that listing opens its own page.
    cy.get('main a[href^="/products/"]')
      .first()
      .then(($link) => {
        const href = $link.attr('href');
        cy.wrap($link).click();
        cy.location('pathname').should('eq', href);
      });
    cy.get('main h1').should('be.visible').and('not.be.empty');
    cy.shouldShowNoAppError();
  });
});
