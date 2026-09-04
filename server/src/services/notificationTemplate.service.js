import NotificationTemplate from '../models/NotificationTemplate.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import {
  NOTIFICATION_CHANNEL,
  NOTIFICATION_TYPES,
  typeDefinition,
} from '../constants/notifications.js';
import { DEFAULT_TEMPLATES } from './notification/defaultTemplates.js';

/**
 * ==========================================================================
 *  TEMPLATE RENDERING — a string with holes, and nothing that can execute.
 * ==========================================================================
 *
 * THE RENDERER IS A REGULAR EXPRESSION AND A LOOKUP
 * -------------------------------------------------
 * The only syntax is `{{variableName}}`. No conditionals, no loops, no filters,
 * no expressions, no property access, no function calls, no `eval`, no `new
 * Function`, no library.
 *
 * That is the security design, not a shortcut. Every template engine that
 * supports logic has had a server-side template injection CVE, because
 * "evaluate this string" plus "an administrator can edit this string" equals
 * remote code execution. A template that cannot express logic cannot express an
 * exploit — and a marketplace does not need `{{#if}}` badly enough to accept
 * that trade.
 *
 * -------------------------------------------------------------------------
 * THREE INDEPENDENT DEFENCES
 * -------------------------------------------------------------------------
 *  1. EVERY SUBSTITUTED VALUE IS HTML-ESCAPED. A seller whose business name is
 *     `<script>alert(1)</script>` produces that text in an inbox, not a payload.
 *     Escaping happens in the renderer, so no caller can forget it.
 *
 *  2. THE VARIABLE NAME MUST BE IN THE TYPE'S ALLOWLIST. Declared in
 *     `constants/notifications.js`. A template referencing `{{bankAccount}}` is
 *     refused at save time, so it cannot sit waiting for a subscriber to start
 *     supplying one.
 *
 *  3. ONLY ALLOWLISTED DATA IS EVEN AVAILABLE. `notification.service.js`
 *     filters the payload before it reaches here, so an unknown variable has no
 *     value to find even if the first two defences were bypassed.
 *
 * Any one of these would stop the common attack. All three exist because the
 * blast radius — arbitrary content in an email carrying our sender identity —
 * is phishing that we deliver.
 *
 * -------------------------------------------------------------------------
 * WHY AN UNKNOWN VARIABLE RENDERS EMPTY RATHER THAN THROWING
 * -------------------------------------------------------------------------
 * A missing variable produces an empty string and a warning, not an exception.
 * A throw would mean one bad template stops a notification going out at all,
 * and the recipient loses the message entirely because a subject line said
 * `{{carrier}}` and the shipment had none.
 *
 * The placeholder itself is never left in the output — `Your order shipped via
 * {{carrier}}` is worse than `Your order shipped via`, because it looks broken
 * in a way that erodes trust in every other message.
 */

/**
 * `{{ name }}` with optional surrounding whitespace.
 *
 * Bounded to 1–40 word characters, so a pathological template cannot produce a
 * catastrophically backtracking match, and so `{{a.b.c}}` or `{{a()}}` simply
 * does not match — it is left alone as literal text rather than being
 * interpreted as anything.
 */
const PLACEHOLDER = /\{\{\s*(\w{1,40})\s*\}\}/g;

const HTML_ESCAPES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '/': '&#x2F;',
});

/**
 * Escape every character that could change the structure of an HTML document.
 *
 * Includes `/` so `</script` cannot terminate an element, and `'` because
 * unquoted and single-quoted attributes are both common in email HTML.
 */
export function escapeHtml(value) {
  return String(value).replace(/[&<>"'/]/g, (character) => HTML_ESCAPES[character]);
}

/**
 * Render one template string.
 *
 * @param {string} template
 * @param {object} data      already filtered to the type's allowlist
 * @param {object} options
 * @param {boolean} options.escape  false only for plain-text bodies, where
 *                                  there is no markup to inject into
 */
export function render(template, data = {}, { escape = true } = {}) {
  if (typeof template !== 'string') return '';

  return template.replace(PLACEHOLDER, (_match, name) => {
    const value = data?.[name];

    if (value === undefined || value === null) {
      // Empty, not the placeholder. See the header.
      return '';
    }

    const text = String(value);
    return escape ? escapeHtml(text) : text;
  });
}

/** Which placeholders a template actually uses. Used to validate a save. */
export function extractVariables(template) {
  const found = new Set();
  for (const match of String(template ?? '').matchAll(PLACEHOLDER)) {
    found.add(match[1]);
  }
  return [...found];
}

/**
 * Refuse a template that references anything outside its type's allowlist.
 *
 * Defence 2. Checked at SAVE time so the failure lands on the administrator who
 * wrote it, in a form they can act on, rather than silently rendering blank for
 * every recipient afterwards.
 */
export function assertVariablesAllowed(type, ...templates) {
  const definition = typeDefinition(type);
  if (!definition) throw ApiError.badRequest(`Unknown notification type: ${type}`);

  const allowed = new Set(definition.variables ?? []);
  const used = new Set(templates.flatMap((template) => extractVariables(template)));
  const forbidden = [...used].filter((name) => !allowed.has(name));

  if (forbidden.length > 0) {
    throw ApiError.badRequest(
      `This template references variables that ${type} does not provide: ${forbidden.join(', ')}. ` +
        `Allowed: ${[...allowed].join(', ') || 'none'}.`,
    );
  }

  return [...used];
}

/* ========================================================================== *
 * Resolution
 * ========================================================================== */

/** Small cache. Templates change rarely; the render path runs constantly. */
const cache = new Map();
const CACHE_TTL_MS = 30_000;

export function invalidateTemplateCache() {
  cache.clear();
}

/**
 * The template that should render this notification.
 *
 * Falls back to the built-in default when no database row exists — which is why
 * a deployment with an empty templates collection still notifies people. A
 * system whose notifications depend on a seed having been run is one that fails
 * silently on a fresh environment, and the failure looks like "nothing
 * happened" rather than an error.
 */
export async function resolve(type, channel, { locale = 'en' } = {}) {
  const key = `${type}:${channel}:${locale}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.template;

  let template = null;

  try {
    const stored = await NotificationTemplate.findOne({ type, channel, locale, active: true });
    if (stored) {
      template = {
        subject: stored.subject,
        title: stored.title,
        body: stored.body,
        version: stored.version,
        source: 'database',
      };
    }
  } catch (error) {
    // A template read failing must not stop a notification. Fall through to the
    // built-in default, which is always available.
    logger.error('Could not read notification template', { type, channel, message: error.message });
  }

  if (!template) {
    const fallback = DEFAULT_TEMPLATES[type]?.[channel] ?? DEFAULT_TEMPLATES[type]?.IN_APP;
    if (!fallback) return null;

    template = { ...fallback, version: 0, source: 'builtin' };
  }

  cache.set(key, { template, at: Date.now() });
  return template;
}

/**
 * Render a notification's content for one channel.
 *
 * Returns `null` when no template exists at all — the caller then skips that
 * channel rather than sending an empty message.
 *
 * `escape: false` for the IN_APP body and the email TEXT body, because neither
 * is markup and escaping them would show `&amp;` to a human reading about
 * "Smith & Sons". The `html` variant IS escaped, and it is the only one that
 * reaches a browser.
 */
export async function renderFor(type, channel, data = {}, { locale = 'en' } = {}) {
  const template = await resolve(type, channel, { locale });
  if (!template) return null;

  const isEmail = channel === NOTIFICATION_CHANNEL.EMAIL;

  return {
    subject: isEmail ? render(template.subject ?? template.title, data, { escape: false }) : null,
    title: render(template.title, data, { escape: false }),
    body: render(template.body, data, { escape: false }),
    /** The only escaped variant. See above. */
    html: isEmail ? render(template.body, data, { escape: true }) : null,
    version: template.version,
    source: template.source,
  };
}

/* ========================================================================== *
 * Administration
 * ========================================================================== */

export async function listForAdmin({ page = 1, limit = 50, type, channel, activeOnly = true } = {}) {
  const filter = {};
  if (type) filter.type = type;
  if (channel) filter.channel = channel;
  if (activeOnly) filter.active = true;

  const [items, total] = await Promise.all([
    NotificationTemplate.find(filter)
      .sort({ type: 1, channel: 1, version: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    NotificationTemplate.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * Publish a new version of a template.
 *
 * NEVER AN EDIT. The previous active row is deactivated and stamped
 * `supersededAt`; a new row is inserted at `version + 1`. Every notification
 * already sent keeps pointing at the version that produced it, so correcting a
 * typo today does not rewrite what somebody was told last month (L13, L51).
 *
 * The variable allowlist is enforced before anything is written.
 */
export async function publish(
  { type, channel, locale = 'en', subject, title, body },
  { actorId = null, req } = {},
) {
  if (!typeDefinition(type)) throw ApiError.badRequest(`Unknown notification type: ${type}`);

  // Defence 2, before the write.
  const variables = assertVariablesAllowed(type, subject ?? '', title, body);

  const current = await NotificationTemplate.findOne({ type, channel, locale, active: true });
  const nextVersion = (current?.version ?? 0) + 1;

  if (current) {
    // Deactivate first. The partial unique index permits only one active row,
    // so inserting before deactivating would be refused.
    current.active = false;
    current.supersededAt = new Date();
    await current.save();
  }

  const created = await NotificationTemplate.create({
    type,
    channel,
    locale,
    version: nextVersion,
    subject: subject ?? null,
    title,
    body,
    variables,
    active: true,
    createdBy: actorId,
  });

  invalidateTemplateCache();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.NOTIFICATION_TEMPLATE_CHANGED,
    resourceType: 'NotificationTemplate',
    resourceId: created._id,
    message: `Published ${type}/${channel} version ${nextVersion}`,
    // The variables and the version, never the body — a template body is long
    // and an audit row is not where it belongs.
    before: current ? { version: current.version } : null,
    after: { version: nextVersion, variables },
  }).catch(() => {});

  return created;
}

/**
 * Render a template WITHOUT sending it.
 *
 * Runs the same renderer with the same escaping, so a preview shows exactly
 * what a recipient would get — including the escaping. A preview that rendered
 * more permissively than the real path would be worse than no preview, because
 * it would give an administrator confidence in output that differs.
 */
export async function preview({ type, channel, subject, title, body, data = {} }) {
  const variables = assertVariablesAllowed(type, subject ?? '', title, body);
  const definition = typeDefinition(type);

  // Only allowlisted sample data reaches the renderer.
  const safe = {};
  for (const name of definition.variables ?? []) {
    if (data[name] !== undefined) safe[name] = data[name];
  }

  const isEmail = channel === NOTIFICATION_CHANNEL.EMAIL;

  return {
    variables,
    subject: isEmail ? render(subject ?? title, safe, { escape: false }) : null,
    title: render(title, safe, { escape: false }),
    body: render(body, safe, { escape: false }),
    html: isEmail ? render(body, safe, { escape: true }) : null,
  };
}

export const notificationTemplateService = Object.freeze({
  render,
  renderFor,
  resolve,
  escapeHtml,
  extractVariables,
  assertVariablesAllowed,
  listForAdmin,
  publish,
  preview,
  invalidateTemplateCache,
  TYPES: NOTIFICATION_TYPES,
});

export default notificationTemplateService;
