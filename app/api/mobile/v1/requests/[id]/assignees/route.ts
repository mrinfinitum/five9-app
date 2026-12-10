import { mobileRoute, readBody, requireBoolean, requireUuid, respond } from "@/lib/mobile/http";
import { toggleAssignee } from "@/lib/requests/service";

/** Assign (`assign: true`) or unassign (`assign: false`) someone (team only). */
export const POST = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  return respond(await toggleAssignee(ctx, params.id, requireUuid(body, "userId"), requireBoolean(body, "assign")));
});
