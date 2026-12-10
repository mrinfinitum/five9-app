import { BadRequest, mobileRoute, readBody, respond } from "@/lib/mobile/http";
import { updatePhone } from "@/lib/requests/service";

/** Set (or clear with `null` / "") a phone number: your own, or anyone's as an admin. */
export const PATCH = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  if (body.phone !== null && typeof body.phone !== "string") throw new BadRequest('"phone" must be a string or null.');
  return respond(await updatePhone(ctx, params.id, body.phone ?? ""));
});
