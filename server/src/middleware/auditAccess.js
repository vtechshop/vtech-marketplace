import mongoose from 'mongoose';
import { recordAudit } from '../services/auditLog.service.js';
import { AUDIT_ACTIONS, ACCESS_SCOPE } from '../models/AuditLog.js';
import { HTTP_STATUS, ERROR_CODES } from '../constants/httpStatus.js';

/**
 * ==========================================================================
 *  ADMINISTRATIVE READS OF PERSONAL DATA ARE AUDITED (Security Fix 5)
 * ==========================================================================
 *
 *   users.get('/:userId', authorize(P.USER_READ_ANY), validate(...),
 *     auditAccess({ scope: 'RECORD', resourceType: 'User', idParam: 'userId',
 *                   permission: P.USER_READ_ANY, categories: [...] }),
 *     controller.getUser);
 *
 * Mounted AFTER `authorize` and `validate`, so a refused or malformed request
 * never writes a row, and BEFORE the controller, so it can see the response
 * on its way out.
 *
 * WHEN THE ROW IS WRITTEN
 * -----------------------
 * Only for a successful response, and BEFORE its bytes leave the server. The
 * response is held until the row is stored. If the row cannot be stored the
 * administrator gets a 503 instead of the data: there is no successful read of
 * these records without an audit entry behind it. A 4xx/5xx (not found,
 * forbidden) is sent untouched and recorded nowhere — nothing was disclosed.
 *
 * WHAT THE ROW HOLDS
 * ------------------
 * Who (actor, roles, request id, ip — as every audit row), the action, the
 * resource id, the data CATEGORIES, the permission and route pattern, the
 * subject's id, document ids, a row count, and the NAMES of list filters.
 * Never the response body: no email, phone, PAN, bank field, signed URL,
 * invoice token or search text can reach it. `access` is a strict typed
 * sub-schema (models/AuditLog.js), so a future summariser cannot add one.
 */

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const asId = (value) => (typeof value === 'string' && OBJECT_ID.test(value) ? new mongoose.Types.ObjectId(value) : null);

/** A route's `summarise(req, body)` may name these. Anything else is dropped. */
function summaryFrom(raw) {
  const summary = raw ?? {};
  return {
    subjectUser: asId(summary.subjectUser),
    subjectSeller: asId(summary.subjectSeller),
    documentIds: (Array.isArray(summary.documentIds) ? summary.documentIds : []).map(asId).filter(Boolean).slice(0, 100),
    resultCount: Number.isInteger(summary.resultCount) ? summary.resultCount : null,
  };
}

/** Names of the query parameters that narrowed a list. Never their values. */
function filterNames(req) {
  const query = req.validated?.query ?? {};
  return Object.keys(query)
    .filter((key) => !['page', 'limit', 'sort'].includes(key) && query[key] !== undefined && query[key] !== '')
    .slice(0, 20);
}

const listCount = (body) => (Array.isArray(body?.data) ? body.data.length : null);

/**
 * @param {object}   spec
 * @param {'RECORD'|'LIST'|'DOCUMENT'} spec.scope
 * @param {string[]} spec.categories       DATA_CATEGORIES values
 * @param {string}   spec.resourceType
 * @param {string}  [spec.idParam]         route param naming the resource
 * @param {string}   spec.permission       the permission the route demands
 * @param {Function}[spec.summarise]       (req, body) => { subjectUser, subjectSeller, documentIds, resultCount }
 * @param {Function}[spec.skip]            (req) => true when the read is not administrative (e.g. one's own account)
 */
export function auditAccess(spec) {
  const action =
    spec.scope === ACCESS_SCOPE.DOCUMENT
      ? AUDIT_ACTIONS.ADMIN_PRIVATE_DOCUMENT_ACCESSED
      : AUDIT_ACTIONS.ADMIN_PERSONAL_DATA_VIEWED;

  return function auditAccessMiddleware(req, res, next) {
    if (spec.skip?.(req)) return next();

    const originalJson = res.json.bind(res);
    const originalEnd = res.end.bind(res);
    let body;
    let settled = false;

    // Capture the object before Express turns it into a string; `json` ends
    // in `end`, where the decision is made.
    res.json = (payload) => {
      body = payload;
      return originalJson(payload);
    };

    res.end = (...args) => {
      if (settled || res.statusCode >= 400) return originalEnd(...args);
      settled = true;

      const params = req.validated?.params ?? req.params ?? {};
      const summary = summaryFrom(
        safely(() => spec.summarise?.(req, body)) ?? (spec.scope === ACCESS_SCOPE.LIST ? { resultCount: listCount(body) } : {}),
      );

      recordAudit({
        req,
        // An administrator acts in no seller's context.
        seller: null,
        action,
        resourceType: spec.resourceType,
        resourceId: spec.idParam ? asId(params[spec.idParam]) : null,
        access: {
          scope: spec.scope,
          categories: spec.categories,
          permission: spec.permission ?? null,
          route: `${req.baseUrl ?? ''}${req.route?.path ?? ''}`.slice(0, 200),
          method: req.method,
          ...summary,
          filters: spec.scope === ACCESS_SCOPE.LIST ? filterNames(req) : [],
        },
      })
        .then((entry) => (entry ? originalEnd(...args) : refuse(res, originalEnd)))
        .catch(() => refuse(res, originalEnd));

      return res;
    };

    return next();
  };
}

function safely(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** The data is not sent. Headers are not yet on the wire, so they can be replaced. */
function refuse(res, originalEnd) {
  for (const header of ['Content-Length', 'Content-Disposition', 'ETag', 'Content-Type']) res.removeHeader(header);
  res.statusCode = HTTP_STATUS.SERVICE_UNAVAILABLE;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  originalEnd(
    JSON.stringify({
      success: false,
      message: 'This record could not be opened because the access could not be recorded. Try again shortly.',
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    }),
  );
}

export default auditAccess;
