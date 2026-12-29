import Store from '../models/Store.js';
import StoreRevision from '../models/StoreRevision.js';
import StoreImage from '../models/StoreImage.js';
import Product from '../models/Product.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { STORE_STATUS } from '../constants/stores.js';
import { STORE_REVISIONS_KEPT } from '../constants/storeThemes.js';
import { STORE_SECTION_IMAGES_MAX } from '../constants/storeSections.js';
import { normalizeTheme, presetCatalogue, resolveTheme, themeProblems } from './storeTheme.js';
import {
  checkReferences,
  pageAvailability,
  parseStoredNavigation,
  parseStoredPages,
  parseStoredSections,
  renderAbout,
  renderNavigation,
  renderSections,
  withSectionIds,
} from './storeSections.js';
import { toPublicJSON } from './store.service.js';
import { recordAudit } from './auditLog.service.js';
import { uploadAsset, deleteAsset, FOLDERS, VISIBILITY } from '../config/storage.js';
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
 * S6a: the theme. S6b: the home page's sections (services/storeSections.js),
 * through the same draft, publish and revision cycle. S6c: the header and
 * footer menus and the About page, through the same cycle again.
 *
 * PREVIEW (S6b). The owner sees their DRAFT drawn exactly as shoppers would
 * see it once published, through `previewForOwner`. It is reached only by the
 * signed-in owner's own routes (no link, no token, nothing public), so a
 * draft never leaks.
 */

const audit = (entry) =>
  recordAudit({ resourceType: 'Store', ...entry }).catch((error) => {
    logger.error('Could not audit a store design change', {
      action: entry.action,
      message: error.message,
    });
  });

/** Stored sections as plain data (they are always the server's own validated output). */
const plainSections = (sections) =>
  (sections ?? []).map((section) => ({
    id: section.id,
    type: section.type,
    settings: JSON.parse(JSON.stringify(section.settings ?? {})),
  }));

/** S6c. Stored menus as plain data (always the server's own validated output). */
const plainMenu = (items) =>
  (items ?? []).map((item) => ({
    label: item.label,
    link: JSON.parse(JSON.stringify(item.link ?? {})),
  }));

const plainPages = (pages) => {
  const about = pages?.about;
  return { about: about?.body ? { heading: about.heading ?? null, body: about.body } : null };
};

/** A stored config as plain data, every field present. */
export function plainConfig(config) {
  return {
    theme: normalizeTheme(config?.theme ?? {}),
    homepage: { sections: plainSections(config?.homepage?.sections) },
    navigation: {
      header: plainMenu(config?.navigation?.header),
      footer: plainMenu(config?.navigation?.footer),
    },
    pages: plainPages(config?.pages),
  };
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

/**
 * S6b. The names of the products the draft and published sections name, for
 * the editor (sections keep only ids). This seller's products only.
 */
export async function designReferences(store) {
  const ids = new Set();
  const addLink = (link) => link?.kind === 'product' && ids.add(String(link.productId));
  for (const config of [store.design?.draft, store.design?.published]) {
    const plain = plainConfig(config);
    for (const { type, settings } of plain.homepage.sections) {
      if (type === 'productGrid') settings.productIds?.forEach((id) => ids.add(String(id)));
      [settings.cta?.link, settings.link].forEach(addLink);
    }
    // S6c. Products the menus link to.
    [...plain.navigation.header, ...plain.navigation.footer].forEach((item) => addLink(item.link));
  }
  if (ids.size === 0) return { products: {} };
  const rows = await Product.find({ _id: { $in: [...ids] }, seller: store.seller })
    .select('name sku status')
    .lean();
  return {
    products: Object.fromEntries(
      rows.map((row) => [
        String(row._id),
        { name: row.name, sku: row.sku ?? null, status: row.status },
      ]),
    ),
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
  store.markModified('design.draft');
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

/**
 * S6b. Sections through the schema and the ownership checks, or 422
 * SECTIONS_INVALID with every problem (field paths as the editor sends them).
 */
async function checkedSections(store, sections, { message }) {
  const parsed = parseStoredSections(sections);
  if (!parsed.success) {
    throw new ApiError(422, message, {
      code: 'SECTIONS_INVALID',
      errors: parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  const checked = await checkReferences(store, withSectionIds(parsed.data.sections));
  if (checked.errors.length) {
    throw new ApiError(422, message, { code: 'SECTIONS_INVALID', errors: checked.errors });
  }
  return checked.sections;
}

/** 422 with every problem, field paths as the editor sends them. */
function invalid(code, message, issues) {
  return new ApiError(422, message, {
    code,
    errors: issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  });
}

/**
 * S6c. Menus through the schema and the ownership checks (every product and
 * collection a link names must be the store's own), or 422 NAVIGATION_INVALID.
 */
async function checkedNavigation(store, navigation, { message }) {
  const parsed = parseStoredNavigation(navigation);
  if (!parsed.success) throw invalid('NAVIGATION_INVALID', message, parsed.error.issues);
  const checked = await checkReferences(store, [], { navigation: parsed.data });
  if (checked.errors.length) {
    throw new ApiError(422, message, { code: 'NAVIGATION_INVALID', errors: checked.errors });
  }
  return { header: parsed.data.header, footer: parsed.data.footer };
}

function checkedPages(pages, { message }) {
  const parsed = parseStoredPages(pages);
  if (!parsed.success) throw invalid('PAGES_INVALID', message, parsed.error.issues);
  return plainPages(parsed.data);
}

/** Write `part` of the draft, keeping the rest. */
async function saveDraftPart(store, part) {
  store.design.draft = { ...plainConfig(store.design?.draft), ...part };
  store.design.draftUpdatedAt = new Date();
  store.design.restoredFrom = null;
  store.markModified('design.draft');
  await store.save();
  return store;
}

/**
 * S6c. Save the header and footer menus to the draft (each the whole list, in
 * order). Shoppers see them once the seller publishes.
 */
export async function saveNavigation(sellerId, input, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const navigation = await checkedNavigation(store, input, {
    message: 'Some menu links need attention.',
  });
  const before = plainConfig(store.design?.draft).navigation;
  await saveDraftPart(store, { navigation });

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED,
    resourceId: store._id,
    message: `Store menus draft saved (header ${navigation.header.length}, footer ${navigation.footer.length} links)`,
    before: { header: before.header.length, footer: before.footer.length },
    after: { header: navigation.header.length, footer: navigation.footer.length },
  });
  return store;
}

/** S6c. Save the About page to the draft (null removes it). */
export async function savePages(sellerId, input, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const pages = checkedPages(input, { message: 'The page needs attention.' });
  const hadAbout = Boolean(plainConfig(store.design?.draft).pages.about);
  await saveDraftPart(store, { pages });

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED,
    resourceId: store._id,
    message: pages.about
      ? 'Store About page draft saved'
      : 'Store About page removed from the draft',
    before: { about: hadAbout },
    after: { about: Boolean(pages.about) },
  });
  return store;
}

/**
 * S6b. Save the home page's sections to the draft: the whole list, in order
 * (adding, removing and moving are all a new list). `input` has passed the
 * route's schema; here every reference is checked to be the store's own.
 */
export async function saveSections(sellerId, input, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  const sections = await checkedSections(store, input.sections, {
    message: 'Some sections need attention.',
  });

  const before = plainConfig(store.design?.draft).homepage.sections;
  store.design.draft = { ...plainConfig(store.design?.draft), homepage: { sections } };
  store.design.draftUpdatedAt = new Date();
  store.design.restoredFrom = null;
  store.markModified('design.draft');
  await store.save();

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_DESIGN_UPDATED,
    resourceId: store._id,
    message: `Store home page draft saved (${sections.length} sections)`,
    before: { sections: before.map((section) => section.type) },
    after: { sections: sections.map((section) => section.type) },
  });
  return store;
}

/**
 * S6b. Upload a picture for a section. Stored in the store's public folder,
 * with a record that ties it to this store: a section may only name pictures
 * its own store uploaded.
 */
export async function uploadSectionImage(sellerId, file, { actorId = null, req } = {}) {
  const store = await storeFor(sellerId);
  if (!file?.buffer) {
    throw ApiError.validation('Choose an image.', [{ field: 'file', message: 'IMAGE_REQUIRED' }]);
  }
  const count = await StoreImage.countDocuments({ store: store._id });
  if (count >= STORE_SECTION_IMAGES_MAX) {
    throw ApiError.conflict(
      `Your store already has ${STORE_SECTION_IMAGES_MAX} section pictures, the most it can keep.`,
      { code: 'STORE_IMAGES_FULL' },
    );
  }

  const stored = await uploadAsset(file.buffer, {
    folder: FOLDERS.STORE_MEDIA,
    visibility: VISIBILITY.PUBLIC,
    resourceType: 'image',
    filename: file.originalname,
  });
  let image;
  try {
    image = await StoreImage.create({
      store: store._id,
      seller: store.seller,
      publicId: stored.publicId,
      url: stored.url,
      uploadedBy: actorId,
    });
  } catch (error) {
    // Stored but not recorded: remove it rather than leave it behind.
    await deleteAsset(stored.publicId, { resourceType: 'image' }).catch(() => {});
    throw error;
  }

  await audit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.STORE_SECTION_IMAGE_UPLOADED,
    resourceId: store._id,
    message: 'Picture uploaded for the store page',
  });
  return { publicId: image.publicId, url: image.url };
}

/** A theme as shoppers' pages receive it (no readability report). */
function shopperTheme(theme) {
  const resolved = resolveTheme(theme);
  return {
    preset: resolved.preset,
    headingFont: resolved.headingFont,
    radius: resolved.radius,
    colors: resolved.colors,
    scale: resolved.scale,
  };
}

/**
 * S6b. The owner's preview: the store as shoppers would see it with the
 * DRAFT published, theme and sections. Works for a store that is not open
 * yet. Products are shown by the shoppers' rules (only those on sale).
 */
export async function previewForOwner(sellerId) {
  const store = await storeFor(sellerId);
  const draft = plainConfig(store.design?.draft);
  const pages = pageAvailability(store, draft.pages);
  return {
    store: toPublicJSON(store, {
      theme: shopperTheme(draft.theme),
      navigation: await renderNavigation(store, draft.navigation, { pages }),
    }),
    sections: await renderSections(store, draft.homepage.sections, { pages }),
    // S6c. The draft About page, as its page would show it.
    about: renderAbout(draft.pages),
    status: store.status,
    hasUnpublishedChanges: store.design?.published
      ? !sameConfig(draft, store.design.published)
      : true,
  };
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
  // S6b. The sections, checked again as a whole: a product, collection or
  // picture they name may have gone since the draft was saved.
  draft.homepage.sections = await checkedSections(store, draft.homepage.sections, {
    message: 'Some sections need attention before you publish.',
  });
  // S6c. The menus and the About page, checked again too.
  draft.navigation = await checkedNavigation(store, draft.navigation, {
    message: 'Some menu links need attention before you publish.',
  });
  draft.pages = checkedPages(draft.pages, {
    message: 'The About page needs attention before you publish.',
  });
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
  store.markModified('design.draft');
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
  store.markModified('design.draft');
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
  return shopperTheme(plainConfig(store.design.published).theme);
}

/**
 * S6b. The PUBLISHED home page sections, drawn for shoppers, while the
 * `storeBuilder` switch is on. Otherwise null: the page shows the store's
 * products as before (switching the builder off hides sections, never deletes
 * them).
 */
export async function publicSections(store, { builderOn }) {
  if (!builderOn || !store?.design?.published) return null;
  const published = plainConfig(store.design.published);
  return renderSections(store, published.homepage.sections, {
    pages: pageAvailability(store, published.pages),
  });
}

/**
 * S6c. The PUBLISHED menus, drawn for shoppers, while `storeBuilder` is on
 * (the default menus, with the platform's policy links, until a design is
 * published). Otherwise null: the store page keeps its S4 look, with no menus.
 */
export async function publicNavigation(store, { builderOn }) {
  if (!builderOn || !store) return null;
  const published = plainConfig(store.design?.published ?? {});
  return renderNavigation(store, published.navigation, {
    pages: pageAvailability(store, published.pages),
  });
}

/**
 * S6c. The PUBLISHED pages for shoppers, while `storeBuilder` is on (no About
 * page until a design with one is published); null when the builder is off.
 */
export function publicPages(store, { builderOn }) {
  if (!builderOn || !store) return null;
  return plainConfig(store.design?.published ?? {}).pages;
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
  designReferences,
  saveSections,
  uploadSectionImage,
  previewForOwner,
  publicSections,
  saveNavigation,
  savePages,
  publicNavigation,
  publicPages,
});

export default storeDesignService;
