import { hasWebAnalyticsAccess } from "@/lib/google/access";
import { json, mobileRoute } from "@/lib/mobile/http";

/** The signed-in user. */
export const GET = mobileRoute(async ({ ctx: { user } }) => {
  return json({
    ok: true,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      isAdmin: user.isAdmin,
      webAnalytics: await hasWebAnalyticsAccess(user.id),
    },
  });
});
