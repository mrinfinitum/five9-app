import { BadRequest, mobileRoute, optionalString, readBody, requireNumber, requireString, respond } from "@/lib/mobile/http";
import { registerAttachment } from "@/lib/requests/service";

/** Step 3 of an upload: record a file that was uploaded to its signed upload URL. */
export const POST = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  const fileName = requireString(body, "fileName");
  if (!fileName.trim()) throw new BadRequest('"fileName" can\'t be empty.');
  const result = await registerAttachment(ctx, {
    requestId: params.id,
    path: requireString(body, "path"),
    fileName,
    fileSize: requireNumber(body, "fileSize"),
    contentType: optionalString(body, "contentType") ?? null,
  });
  return respond(result, 201);
});
