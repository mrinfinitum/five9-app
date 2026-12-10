import "server-only";
import { resolveCurrentUser } from "@/lib/current-user";
import { publicOrigin } from "@/lib/request-origin";
import type { ServiceContext } from "@/lib/requests/service";
import { bearerToken, createBearerClient } from "@/lib/supabase/bearer";

/**
 * Signs in a mobile API call from its `Authorization: Bearer <Supabase access
 * token>` header. The token is verified (signature and expiry) with
 * `auth.getClaims`, then resolved to the same user the web app would see —
 * including the deactivated-account check and preset-admin promotion — via
 * the shared resolveCurrentUser. Returns null when the token is missing,
 * invalid, expired, or belongs to a deactivated or unknown account.
 *
 * The returned client acts as the user (publishable key + their token), so
 * row-level security applies exactly as on the web.
 */
export async function authenticateMobile(request: Request): Promise<ServiceContext | null> {
  const token = bearerToken(request);
  if (!token) return null;
  const supabase = createBearerClient(token);
  const { data, error } = await supabase.auth.getClaims(token);
  if (error || !data?.claims?.sub) return null;
  const user = await resolveCurrentUser(supabase, data.claims);
  if (!user) return null;
  // Same rules as the web: NEXT_PUBLIC_SITE_URL, else the deployment's own URL, else this request's host.
  return { user, supabase, origin: await publicOrigin() };
}
