import { z } from "zod";
import { apiRequest } from "@/lib/api/client";

// Thin wrappers over Better Auth endpoints served by the API under /v1/auth.
// The browser holds an httpOnly session cookie; no token is ever exposed to JS.

const authUserSchema = z.object({ user: z.object({ id: z.string(), email: z.string() }) });

export function signIn(input: { email: string; password: string }) {
  return apiRequest("/v1/auth/sign-in/email", { method: "POST", body: input, schema: authUserSchema });
}

export function signUp(input: { name: string; email: string; password: string }) {
  return apiRequest("/v1/auth/sign-up/email", { method: "POST", body: input, schema: authUserSchema });
}

export function signOut() {
  return apiRequest("/v1/auth/sign-out", { method: "POST", body: {} });
}

const deviceVerificationSchema = z.object({
  user_code: z.string(),
  status: z.string(),
  client_id: z.string().optional(),
});
export type DeviceVerification = z.infer<typeof deviceVerificationSchema>;

/** Looks up a CLI login code. Also binds the pending request to the signed-in user. */
export function verifyDeviceCode(userCode: string) {
  return apiRequest(`/v1/auth/device?user_code=${encodeURIComponent(userCode)}`, { schema: deviceVerificationSchema });
}

export function approveDeviceCode(userCode: string) {
  return apiRequest("/v1/auth/device/approve", { method: "POST", body: { userCode } });
}

export function denyDeviceCode(userCode: string) {
  return apiRequest("/v1/auth/device/deny", { method: "POST", body: { userCode } });
}

/** Emails a reset link. Always succeeds from the user's point of view (no account enumeration). */
export function requestPasswordReset(email: string) {
  return apiRequest("/v1/auth/request-password-reset", {
    method: "POST",
    body: { email, redirectTo: `${window.location.origin}/reset-password` },
  });
}

export function resetPassword(token: string, newPassword: string) {
  return apiRequest("/v1/auth/reset-password", { method: "POST", body: { token, newPassword } });
}
