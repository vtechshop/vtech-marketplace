import { useMutation } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import type { SessionUser } from '../../auth/session';

/**
 * ==========================================================================
 *  THE ACCOUNT'S OWN DETAILS
 * ==========================================================================
 *
 * The same four operations the website's account pages perform, on the same
 * routes. None of them takes a user id: each acts on whoever is signed in, and
 * the server reads that from the session, never from the request.
 *
 *   PATCH /users/me              name and phone
 *   PATCH /auth/change-password  a new password, proved with the current one
 *   POST  /auth/forgot-password  ask for a reset link by email
 *   POST  /auth/reset-password   set a new password with the emailed token
 *
 * The password rules are the SERVER's (`auth.validation.js`): 8 to 128
 * characters, with at least one letter and one number. `passwordProblem` states
 * them so a form can say what is wrong before sending; the server decides.
 */

/** What is wrong with a proposed password, in the server's words — or null. */
export function passwordProblem(value: string): string | null {
  if (value.length < 8) return 'Password must be at least 8 characters';
  if (value.length > 128) return 'Password must be at most 128 characters';
  if (!/[a-zA-Z]/.test(value)) return 'Password must contain at least one letter';
  if (!/\d/.test(value)) return 'Password must contain at least one number';
  return null;
}

/**
 * Change the name or the phone number.
 *
 * Only what was changed is sent (the server refuses an empty change). The
 * email is not among the fields: it cannot be edited here, as on the website.
 * The session's copy of the account is re-read afterwards, so every screen that
 * shows the name shows the new one.
 */
export function useUpdateProfile() {
  const { refreshProfile } = useAuth();

  return useMutation({
    mutationFn: (changes: { firstName?: string; lastName?: string; phone?: string | null }) =>
      api.patch<{ user: SessionUser }>(ENDPOINTS.users.me, changes),
    retry: 0,
    onSuccess: () => refreshProfile().catch(() => {}),
  });
}

/**
 * Change the password.
 *
 * The server REVOKES EVERY SESSION when it does this, this one included, and
 * issues no new token: the answer is "Password changed. Please sign in again."
 * So the caller must end the local session afterwards (`endSessionLocally`) —
 * not sign out through the server, whose session no longer exists.
 */
export function useChangePassword() {
  return useMutation({
    mutationFn: (input: { currentPassword: string; newPassword: string }) =>
      api.patch(ENDPOINTS.auth.changePassword, input),
    // Never repeated: a second attempt would be made with a session the first
    // one has already ended.
    retry: 0,
  });
}

/**
 * Ask for a reset link.
 *
 * The answer is the same whether or not the address has an account — "If that
 * email address has an account, a reset link is on its way." — so this cannot
 * be used to find out who is registered. The screen says exactly that and no
 * more.
 */
export function useForgotPassword() {
  return useMutation({
    mutationFn: (email: string) =>
      api.post(ENDPOINTS.auth.forgotPassword, { email }, { anonymous: true }),
    retry: 0,
  });
}

/** Set a new password with the token from the emailed link. */
export function useResetPassword() {
  return useMutation({
    mutationFn: (input: { token: string; newPassword: string }) =>
      api.post(ENDPOINTS.auth.resetPassword, input, { anonymous: true }),
    retry: 0,
  });
}
