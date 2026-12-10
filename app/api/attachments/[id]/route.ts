import { NextResponse, type NextRequest } from "next/server";
import { attachmentSignedUrl } from "@/lib/requests/service";
import { createClient } from "@/lib/supabase/server";

/**
 * Opens an attachment via a short-lived signed URL, if the user can see its
 * request. Cookie session only; the mobile app uses
 * GET /api/mobile/v1/attachments/[id], which returns the URL as JSON.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const download = request.nextUrl.searchParams.get("download") === "1";
  const result = await attachmentSignedUrl(await createClient(), id, { download });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.redirect(result.url);
}
