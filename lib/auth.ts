import "server-only";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { resolveCurrentUser, type CurrentUser } from "@/lib/current-user";
import { createClient } from "@/lib/supabase/server";

export type { CurrentUser } from "@/lib/current-user";

/**
 * Reads the signed-in user and their profile. Returns null when signed out
 * or when the account has been deactivated. Preset admins (ADMIN_EMAILS) are
 * promoted and re-activated automatically (see resolveCurrentUser).
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  // Session checks compare token expiry with the clock, so always run at request time.
  await connection();
  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  return resolveCurrentUser(supabase, claimsData?.claims);
});

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?error=no_access");
  return user;
}

export async function requireAdmin() {
  const user = await requireUser();
  if (!user.isAdmin) redirect("/boards");
  return user;
}
