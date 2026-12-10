import { mobileRoute, respond } from "@/lib/mobile/http";
import { attachmentSignedUrl, deleteAttachment } from "@/lib/requests/service";

/** A short-lived signed URL to open (or, with `?download=1`, save) a file. */
export const GET = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const download = request.nextUrl.searchParams.get("download") === "1";
  return respond(await attachmentSignedUrl(ctx.supabase, params.id, { download, expiresIn: 300 }));
});

/** Delete a file (team only). */
export const DELETE = mobileRoute<{ id: string }>(async ({ ctx, params }) => {
  return respond(await deleteAttachment(ctx, params.id));
});
