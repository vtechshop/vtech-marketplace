/**
 * Run a form's field checks (from `fieldRules.js`) in one go. The app's twin
 * of `client/src/lib/validateForm.js`.
 *
 *   const { errors, values, ok } = validateForm({
 *     firstName: checkFirstName(form.firstName),
 *     confirmPassword: checkPasswordConfirmation(form.password, form.confirm),
 *   });
 *
 * Each entry is a check result (`{ value, error }`) or a bare error sentence /
 * null. `errors` holds only the fields that failed, keyed like the server's
 * `fieldErrors`; `values` holds the cleaned values to send.
 */
type CheckResult = { value: unknown; error: string | null } | string | null | undefined;

export function validateForm(results: Record<string, CheckResult>) {
  const errors: Record<string, string> = {};
  const values: Record<string, any> = {};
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
