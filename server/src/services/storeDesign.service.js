import Store from '../models/Store.js';
import StoreRevision from '../models/StoreRevision.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { STORE_STATUS } from '../constants/stores.js';
import { STORE_REVISIONS_KEPT } from '../constants/storeThemes.js';
import { normalizeTheme, presetCatalogue, resolveTheme, themeProblems } from './storeTheme.js';
import { recordAudit } from './auditLog.service.js';
import withTransaction from '../utils/withTransaction.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  STORE DESIGN (SaaS S6a): draft, publish, revisions, roll back
 * ==========================================================================
 *
 * The seller edits the DRAFT. Shoppers see the PUBLISHED copy, which changes
 * only when the seller publishes: the whole draft is checked again, copied,
 * the version goes up by one and a StoreRevision is written (the last 20 are
 * kept). Restoring a revision copies it into the draft; nothing reaches
 * shoppers until it is published.
 *
 * Every function takes the seller id the route resolved from the TOKEN
 * (`requireSellerContext`). Revisions are looked up by this seller's store, so
 * one seller can never read or restore another's.
 *
 * In S6a the design is the theme. S6b and S6c add sections, navigation and
 * pages to the same draft/publish cycle.
 */

const audit = (entry) =>
  recordAudit({ resourceType: 'Store', ...entry }).catch((error) => {
    logger.error('Could not audit a store design change', {
      action: entry.action,
      message: error.message,
    });
  });

/** A stored config as plain data, every field present. */
export function plainConfig(config) {
  return { theme: normalizeTheme(config?.theme ?? {}) };
}

const sameConfig = (a, b) => JSON.stringify(plainConfig(a)) === JSON.stringify(plainConfig(b));

/** A design with nothing chosen: the classic preset. */
const emptyConfig = () => plainConfig({});

async function storeFor(sellerId) {
  const store = await Store.findOne({ seller: sellerId });
  if (!store) throw ApiError.notFound('Open Store settings first to set up your store.');
  return store;
}

/** What the design editor shows. */
export function toDesignJSON(store) {
  const design = store.design ?? {};
  const draft = plainConfig(design.draft);
  const published = design.published ? plainConfig(design.published) : null;
  return {
    draft,
    published,
    version: design.version ?? 0,
    publishedAt: design.publishedAt ?? null,
    draftUpdatedAt: design.draftUpdatedAt ?? null,
    restoredFrom: design.restoredFrom ?? null,
    hasUnpublishedChanges: published ? !sameConfig(draft, published) : true,
    resolved: {
      draft: resolveTheme(draft.theme),
      published: published ? resolveTheme(published.theme) : null,
    },
    canPublish: store.status !== STORE_STATUS.SUSPENDED,
  };
}

/** The presets the editor offers, each fully resolved. Same for every seller. */
export const themes = () => presetCatalogue();

/** A theme resolved without saving: the editor's live preview. */
export function previewTheme(input) {
  const theme = normalizeTheme(input);
  return { theme, resolved: resolveTheme(theme), problems: themeProblems(theme) };
}

/** GET: the seller's design. */
export async function getDesign(sellerId) {
  return storeFor(sellerId);
}

/** Save the draft theme. Refused (422) if any colour pairing is not readable. */
export async function saveTheme(sellerId, input, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const theme = normalizeTheme(input);
  const problems = themeProblems(theme);
  if (problems.length) {
    throw new ApiError(422, 'Some colours would be hard to read. Choose darker or lighter ones.', {
      code: 'THEME_NOT_READABLE',
      errors: problems,
    });
  }

  const before = plainConfig(store.design?.draft).theme;
  store.design.draft = { ...plainConfig(store.design?.draft), theme };
  store.design.draftUpdatedAt = new Date();
  store.design.restoredFrom = null;
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED,
    resourceId: store._id,
    message: `Store design draft saved (theme ${theme.preset})`,
    before: { theme: before },
    after: { theme },
  });
  return store;
}

async function prune(storeId, latestVersion, session) {
  const oldest = latestVersion - STORE_REVISIONS_KEPT;
  if (oldest < 1) return;
  await StoreRevision.deleteMany({ store: storeId, version: { $lte: oldest } }, { session });
}

/**
 * Publish the draft. Checked again as a whole (rules may have tightened since
 * it was saved). Publishing an unchanged draft changes nothing. A SUSPENDED
 * store cannot publish; its draft can still be edited.
 *
 * Two publishes at once: the revision's unique `{store, version}` and the
 * version-matched store update mean exactly one wins; the other is told to
 * reload and try again.
 */
export async function publishDesign(sellerId, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  if (store.status === STORE_STATUS.SUSPENDED) {
    throw ApiError.conflict(
      'Your store has been suspended by the marketplace. Please contact support.',
      { code: 'STORE_SUSPENDED' },
    );
  }

  const draft = plainConfig(store.design?.draft);
  const problems = themeProblems(draft.theme);
  if (problems.length) {
    throw new ApiError(422, 'Your design has colours that would be hard to read. Fix them first.', {
      code: 'THEME_NOT_READABLE',
      errors: problems,
    });
  }
  if (store.design?.published && sameConfig(draft, store.design.published)) return store;

  const current = store.design?.version ?? 0;
  const next = current + 1;
  const now = new Date();
  const restoredFrom = store.design?.restoredFrom ?? null;

  try {
    await withTransaction(
      async (session) => {
        await StoreRevision.create(
          [
            {
              store: store._id,
              seller: store.seller,
              version: next,
              config: draft,
              publishedBy: actorId,
              publishedAt: now,
              restoredFrom,
            },
          ],
          { session },
        );
        const updated = await Store.updateOne(
          {
            _id: store._id,
            ...(current === 0
              ? { 'design.version': { $in: [0, null] } }
              : { 'design.version': current }),
          },
          {
            $set: {
              'design.published': draft,
              'design.version': next,
              'design.publishedAt': now,
              'design.publishedBy': actorId,
              'design.restoredFrom': null,
            },
          },
          { session },
        );
        if (updated.matchedCount !== 1) throw new Error('DESIGN_VERSION_MOVED');
        await prune(store._id, next, session);
      },
      { label: 'store design publish' },
    );
  } catch (error) {
    if (error?.code === 11000 || error?.message === 'DESIGN_VERSION_MOVED') {
      throw ApiError.conflict(
        'Your design was published from somewhere else just now. Reload and try again.',
        { code: 'DESIGN_VERSION_CONFLICT' },
      );
    }
    throw error;
  }

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_DESIGN_PUBLISHED,
    resourceId: store._id,
    message: restoredFrom
      ? `Store design version ${next} published (restored from version ${restoredFrom})`
      : `Store design version ${next} published`,
    before: { version: current },
    after: { version: next },
  });
  return storeFor(sellerId);
}

/** Throw away the draft: back to what shoppers see (or the classic preset if never published). */
export async function discardDraft(sellerId, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const target = store.design?.published ? plainConfig(store.design.published) : emptyConfig();
  if (sameConfig(store.design?.draft, target) && !store.design?.restoredFrom) return store;

  store.design.draft = target;
  store.design.draftUpdatedAt = new Date();
  store.design.restoredFrom = null;
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_DESIGN_DISCARDED,
    resourceId: store._id,
    message: 'Unpublished store design changes discarded',
  });
  return store;
}

/** A revision as the history list shows it. */
export function toRevisionJSON(revision, { currentVersion = 0 } = {}) {
  const config = plainConfig(revision.config);
  return {
    version: revision.version,
    publishedAt: revision.publishedAt,
    restoredFrom: revision.restoredFrom ?? null,
    live: revision.version === currentVersion,
    config,
    resolved: resolveTheme(config.theme),
  };
}

/** The kept revisions, newest first. */
export async function listRevisions(sellerId) {
  const store = await storeFor(sellerId);
  const revisions = await StoreRevision.find({ store: store._id })
    .sort({ version: -1 })
    .limit(STORE_REVISIONS_KEPT)
    .lean();
  const currentVersion = store.design?.version ?? 0;
  return revisions.map((revision) => toRevisionJSON(revision, { currentVersion }));
}

/** Copy a revision into the draft. Shoppers see nothing new until the seller publishes. */
export async function restoreRevision(sellerId, version, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const revision = await StoreRevision.findOne({ store: store._id, version }).lean();
  if (!revision) {
    throw ApiError.notFound('That version is not kept any more.', {
      code: 'REVISION_NOT_FOUND',
    });
  }

  store.design.draft = plainConfig(revision.config);
  store.design.draftUpdatedAt = new Date();
  store.design.restoredFrom = version;
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_DESIGN_RESTORED,
    resourceId: store._id,
    message: `Store design version ${version} copied into the draft`,
    after: { restoredFrom: version },
  });
  return store;
}

/**
 * What shoppers' pages draw with: the PUBLISHED theme, only while the
 * `storeBuilder` switch is on. Otherwise null, and the page keeps the
 * marketplace's own look (switching the builder off hides designs, it never
 * deletes them).
 */
export function publicTheme(store, { builderOn }) {
  if (!builderOn || !store?.design?.published) return null;
  const resolved = resolveTheme(plainConfig(store.design.published).theme);
  return {
    preset: resolved.preset,
    headingFont: resolved.headingFont,
    radius: resolved.radius,
    colors: resolved.colors,
    scale: resolved.scale,
  };
}

export const storeDesignService = Object.freeze({
  toDesignJSON,
  themes,
  previewTheme,
  getDesign,
  saveTheme,
  publishDesign,
  discardDraft,
  listRevisions,
  restoreRevision,
  publicTheme,
  plainConfig,
});

export default storeDesignService;
