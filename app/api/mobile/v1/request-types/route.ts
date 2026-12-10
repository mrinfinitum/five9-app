import { mobileRoute, readBody, requireString, respond } from "@/lib/mobile/http";
import { createRequestType } from "@/lib/requests/service";

/** Add a request category (or bring back an inactive one with the same name). */
export const POST = mobileRoute(async ({ request, ctx }) => {
  const body = await readBody(request);
  return respond(await createRequestType(ctx, requireString(body, "name")));
});
