import { mobileRoute, readBody, respond, stringArray } from "@/lib/mobile/http";
import { notifyAttachments } from "@/lib/requests/service";

/** Step 4 of an upload: one email about the batch, after every file is registered. */
export const POST = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  return respond(await notifyAttachments(ctx, params.id, stringArray(body, "fileNames")));
});
