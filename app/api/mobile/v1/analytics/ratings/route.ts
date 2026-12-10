import { apiError, json, mobileRoute } from "@/lib/mobile/http";
import { listRatings } from "@/lib/requests/survey";

/** Every answered satisfaction rating (board, score, date), for the all-boards analytics. Admins only, as on the web. */
export const GET = mobileRoute(async ({ ctx }) => {
  if (!ctx.user.isAdmin) return apiError(403, "Only admins can see analytics across all boards.");
  return json({ ok: true, ratings: await listRatings() });
});
