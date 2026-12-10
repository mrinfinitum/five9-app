import { mobileRoute, respond } from "@/lib/mobile/http";
import { markRequestRead } from "@/lib/requests/service";

/** Mark the request's conversation as read (clears its unread badge). */
export const POST = mobileRoute<{ id: string }>(async ({ ctx, params }) => {
  return respond(await markRequestRead(ctx, params.id));
});
