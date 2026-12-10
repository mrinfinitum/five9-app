import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPresetAdmin } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";

export type CurrentUser = {
  id: string;
  email: string;
  name: string;
  role: "admin" | "member";
  /** Admins see every board and the admin screen; members only see boards they're given. */
  isAdmin: boolean;
  isPresetAdmin: boolean;
};

/** The verified JWT claims this needs (from `auth.getClaims()`). */
export type UserClaims = { sub?: string; email?: unknown } | null | undefined;

/**
 * Turns verified claims into the signed-in user, reading their profile with
 * `supabase` (a client acting as that user, so RLS applies). Returns null when
 * there's no user or the account has been deactivated. Preset admins
 * (ADMIN_EMAILS) are promoted and re-activated automatically.
 *
 * Shared by the cookie session (lib/auth.ts) and bearer tokens (lib/mobile/auth.ts).
 */
export async function resolveCurrentUser(supabase: SupabaseClient, claims: UserClaims): Promise<CurrentUser | null> {
  if (!claims?.sub) return null;

  const userId = claims.sub;
  const email = String(claims.email ?? "").toLowerCase();
  const preset = isPresetAdmin(email);

  let { data: profile } = await supabase
    .from("profiles")
    .select("id, email, full_name, role, is_active")
    .eq("id", userId)
    .maybeSingle();

  if (preset && (!profile || profile.role !== "admin" || !profile.is_active)) {
    const admin = createAdminClient();
    // Only promote someone who has proven they own the address (an accepted
    // invite or a used email link), never a self sign-up with an unconfirmed email.
    const { data: authUser } = await admin.auth.admin.getUserById(userId);
    const confirmed =
      authUser.user?.email?.toLowerCase() === email && Boolean(authUser.user.email_confirmed_at || authUser.user.confirmed_at);
    // The profile row is created with the address the account was invited
    // with; an account that later changed its email to a preset address
    // still has its old one here, so it isn't promoted.
    const invitedAs = profile ? profile.email.toLowerCase() === email : false;
    if (!confirmed || !invitedAs) return null;
    const { data: upserted } = await admin
      .from("profiles")
      .upsert({ id: userId, email, role: "admin", is_active: true }, { onConflict: "id" })
      .select("id, email, full_name, role, is_active")
      .single();
    profile = upserted;
  }

  if (!profile || !profile.is_active) return null;

  return {
    id: userId,
    email,
    name: profile.full_name || email.split("@")[0],
    role: profile.role === "admin" ? "admin" : "member",
    isAdmin: profile.role === "admin",
    isPresetAdmin: preset,
  };
}
