import { BadRequest, isUuid, mobileRoute, readBody, respond } from "@/lib/mobile/http";
import { deleteRequest, getRequest, updateRequest, type RequestPatch } from "@/lib/requests/service";

/** One request with its conversation and files. */
export const GET = mobileRoute<{ id: string }>(async ({ ctx, params }) => {
  return respond(await getRequest(ctx, params.id));
});

const STRING_FIELDS = ["title", "status", "priority"] as const;
const NULLABLE_STRING_FIELDS = ["description", "requestType", "dueDate"] as const;

/** Change any of the request's fields; only the keys sent are changed. */
export const PATCH = mobileRoute<{ id: string }>(async ({ request, ctx, params }) => {
  const body = await readBody(request);
  const patch: RequestPatch = {};
  for (const key of STRING_FIELDS) {
    if (!(key in body)) continue;
    if (typeof body[key] !== "string") throw new BadRequest(`"${key}" must be a string.`);
    patch[key] = body[key] as string;
  }
  for (const key of NULLABLE_STRING_FIELDS) {
    if (!(key in body)) continue;
    const value = body[key];
    if (value !== null && typeof value !== "string") throw new BadRequest(`"${key}" must be a string or null.`);
    if (key === "description") patch.description = (value ?? "") as string;
    else patch[key] = value as string | null;
  }
  if ("sortOrder" in body) {
    if (typeof body.sortOrder !== "number" || !Number.isFinite(body.sortOrder)) throw new BadRequest('"sortOrder" must be a number.');
    patch.sortOrder = body.sortOrder;
  }
  if ("requesterId" in body) {
    if (!isUuid(body.requesterId)) throw new BadRequest('"requesterId" must be an id.');
    patch.requesterId = body.requesterId;
  }
  return respond(await updateRequest(ctx, params.id, patch));
});

/** Delete a request and its files (team only). */
export const DELETE = mobileRoute<{ id: string }>(async ({ ctx, params }) => {
  return respond(await deleteRequest(ctx, params.id));
});
