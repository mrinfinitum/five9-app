import { mobileRoute, respond } from "@/lib/mobile/http";
import { archiveClosed } from "@/lib/requests/service";

/** Archive every completed or cancelled request on the board. */
export const POST = mobileRoute<{ id: string }>(async ({ ctx, params }) => {
  return respond(await archiveClosed(ctx, params.id));
});
