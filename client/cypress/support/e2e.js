/**
 * Loaded before every Cypress spec.
 *
 * Deliberately almost empty. Cypress already fails a test on an uncaught
 * exception in the page, and that default is kept: nothing here swallows an
 * application error.
 */

/** The page shows neither the error boundary nor the "not found" page. */
Cypress.Commands.add('shouldShowNoAppError', () => {
  cy.contains('h1', 'Something went wrong').should('not.exist');
  cy.contains('h1', 'Page not found').should('not.exist');
});
