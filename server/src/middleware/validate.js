import ApiError from '../utils/ApiError.js';

/**
 * Request validation via Zod schemas.
 *
 *   router.post('/login', validate({ body: loginSchema }), controller.login)
 *
 * Validated, coerced output lands on `req.validated.{body,query,params}`.
 * Controllers must read from there, not from the raw request — that is what
 * guarantees defaults are applied, numbers are numbers, and unknown keys have
 * been stripped.
 *
 * Note: Express 5 exposes `req.query` as a read-only getter, so overwriting it
 * in place is not an option. `req.validated` is the supported pattern.
 */
export function validate(schemas) {
  return function validateMiddleware(req, _res, next) {
    const validated = {};
    const issues = [];

    for (const source of ['body', 'query', 'params']) {
      const schema = schemas[source];
      if (!schema) continue;

      const result = schema.safeParse(req[source]);

      if (result.success) {
        validated[source] = result.data;
      } else {
        for (const issue of result.error.issues) {
          issues.push({
            field: [source, ...issue.path].join('.'),
            message: issue.message,
            code: issue.code,
          });
        }
      }
    }

    if (issues.length > 0) {
      return next(ApiError.validation('Request validation failed', issues));
    }

    req.validated = { ...req.validated, ...validated };
    return next();
  };
}

export default validate;
