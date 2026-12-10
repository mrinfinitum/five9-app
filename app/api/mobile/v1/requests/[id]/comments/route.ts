import { BadRequest, mobileRoute, readBody, requireString, respond } from "@/lib/mobile/http";
import { addComment } from "@/lib/requests/service";

/** Post to the conversation. `isInternal` notes are only seen by the team. */
export const POST = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  if (body.isInternal !== undefined && typeof body.isInternal !== "boolean") throw new BadRequest('"isInternal" must be true or false.');
  return respond(await addComment(ctx, params.id, requireString(body, "body"), body.isInternal === true), 201);
});
