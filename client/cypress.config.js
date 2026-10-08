import { defineConfig } from 'cypress';

/**
 * Cypress, against the same isolated stack the Playwright suite uses.
 *
 * This file only describes the BROWSER side. The stack itself — a private
 * in-memory MongoDB, the real API with every external provider on its mock, the
 * project's own seed data, and the Vite app — is brought up by
 * `cypress/run-stack.mjs`, which the `test:cypress` scripts call. Run Cypress
 * on its own and there is nothing at the address below to test.
 *
 * Nothing here points at Atlas, a deployed API or a real credential.
 */

const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5199);

export default defineConfig({
  e2e: {
    baseUrl: `http://127.0.0.1:${WEB_PORT}`,
    specPattern: 'cypress/e2e/**/*.cy.js',
    supportFile: 'cypress/support/e2e.js',
    // No fixture files yet; the seeded stack is the data.
    fixturesFolder: false,
    // Shows "Run all specs" in the interactive runner, so the whole suite can
    // be watched in one browser run. Changes nothing about `cypress run`.
    experimentalRunAllSpecs: true,
  },

  // The run's evidence goes beside Playwright's, in the folder git already
  // ignores (`test-results`), so a run never leaves anything to commit.
  screenshotsFolder: 'test-results/cypress/screenshots',
  videosFolder: 'test-results/cypress/videos',
  downloadsFolder: 'test-results/cypress/downloads',
  video: false,

  // The same patience the Playwright suite allows a page and a request.
  defaultCommandTimeout: 15_000,
  pageLoadTimeout: 30_000,

  // No retries: a failure should be seen, not retried away.
  retries: 0,
});
