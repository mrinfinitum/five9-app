import { json, mobileRoute, readBody, requireNumber, requireString, respond } from "@/lib/mobile/http";
import { ATTACHMENT_BUCKET } from "@/lib/requests/constants";
import { createUploadTarget } from "@/lib/requests/service";

/** Step 1 of an upload: a one-time signed upload token for one file. */
export const POST = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  const result = await createUploadTarget(ctx, params.id, requireString(body, "fileName"), requireNumber(body, "fileSize"));
  if (!result.ok) return respond(result);
  return json({ ok: true, bucket: ATTACHMENT_BUCKET, path: result.path, token: result.token });
});
