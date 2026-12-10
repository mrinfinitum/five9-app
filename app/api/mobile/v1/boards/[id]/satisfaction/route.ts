import { apiError, json, mobileRoute } from "@/lib/mobile/http";
import { getSatisfactionPulse } from "@/lib/requests/survey";

/**
 * Average requester rating on a board for this week, this month and year to
 * date: the same figures as the web board's analytics page, for anyone who can
 * open the board. Only averages and counts leave the server, never single answers.
 */
export const GET = mobileRoute<{ id: string }>(async ({ ctx, params }) => {
  const { data: access, error } = await ctx.supabase.rpc("board_access", { target_board: params.id });
  if (error) throw new Error(error.message);
  if (!access) return apiError(404, "Not found.");
  return json({ ok: true, pulse: await getSatisfactionPulse(params.id) });
});
