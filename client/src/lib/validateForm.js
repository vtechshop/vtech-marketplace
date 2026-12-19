/**
 * Run a form's field checks (from `fieldRules.js`) in one go.
 *
 *   const { errors, values, ok } = validateForm({
 *     firstName: checkFirstName(form.firstName),
 *     email: checkEmail(form.email),
 *     confirmPassword: checkPasswordConfirmation(form.password, form.confirmPassword),
 *   });
 *
 * Each entry is either a check result (`{ value, error }`) or a bare error
 * sentence / null (as `checkPasswordConfirmation` returns). `errors` holds only
 * the fields that failed, keyed like the server's `fieldErrors`, so the same
 * `error={fieldErrors.x}` props show both. `values` holds the cleaned values to
 * send.
 */
export function validateForm(results) {
  const errors = {};
  const values = {};
  for (const [name, result] of Object.entries(results)) {
    if (result && typeof result === 'object') {
      if (result.error) errors[name] = result.error;
      else values[name] = result.value;
    } else if (typeof result === 'string' && result) {
      errors[name] = result;
    }
  }
  return { errors, values, ok: Object.keys(errors).length === 0 };
}
