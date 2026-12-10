import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabasePublishableKey, supabaseUrl } from "@/lib/env";

/** The access token from an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

/**
 * Supabase client acting as the holder of `accessToken` (a Supabase access
 * token from the mobile app's own sign-in). It uses the publishable key and
 * sends the token on every request, so row-level security applies exactly as
 * it does for the same person on the web. It never stores or refreshes a
 * session; the token must still be verified (see lib/mobile/auth.ts).
 */
export function createBearerClient(accessToken: string) {
  return createClient(supabaseUrl(), supabasePublishableKey(), {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}
