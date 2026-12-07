/**
 * "Ask AI" — the daily question counts.
 *
 * A new collection, so nothing existing is touched. `createIndexes` (not
 * `syncIndexes`) only ever adds the indexes the model declares and never drops
 * one, so running this cannot remove anything.
 *
 *   assistantusages { user, day } unique   — one count per person per day,
 *                                            which the atomic limit relies on
 *                   { expiresAt } TTL      — old counts remove themselves
 */

export const name = '029-assistant-usage-indexes';

export async function up({ logger }) {
  const { default: AssistantUsage } = await import('../src/models/AssistantUsage.js');
  await AssistantUsage.createIndexes();
  const built = await AssistantUsage.collection.indexes();
  logger.info('Indexes ensured: AssistantUsage', { names: built.map((index) => index.name) });
}
