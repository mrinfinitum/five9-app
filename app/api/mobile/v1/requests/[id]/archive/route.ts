import { BadRequest, mobileRoute, readBody, respond } from "@/lib/mobile/http";
import { setArchived } from "@/lib/requests/service";

/** Archive (default) or restore (`archived: false`) a request (team only). */
export const POST = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  if (body.archived !== undefined && typeof body.archived !== "boolean") throw new BadRequest('"archived" must be true or false.');
  return respond(await setArchived(ctx, params.id, body.archived !== false));
});
