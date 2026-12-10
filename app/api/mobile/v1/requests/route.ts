import { BadRequest, isUuid, mobileRoute, optionalString, readBody, requireUuid, respond, stringArray } from "@/lib/mobile/http";
import { submitRequest } from "@/lib/requests/service";

/** Submit a new request (same rules as the web form). */
export const POST = mobileRoute(async ({ request, ctx }) => {
  const body = await readBody(request);
  const requesterId = optionalString(body, "requesterId");
  if (requesterId !== undefined && !isUuid(requesterId)) throw new BadRequest('"requesterId" must be an id.');
  const assigneeIds = stringArray(body, "assigneeIds");
  if (!assigneeIds.every(isUuid)) throw new BadRequest('"assigneeIds" must be a list of ids.');
  const result = await submitRequest(ctx, {
    boardId: requireUuid(body, "boardId"),
    title: optionalString(body, "title") ?? "",
    description: optionalString(body, "description"),
    requestType: optionalString(body, "requestType"),
    priority: optionalString(body, "priority"),
    dueDate: optionalString(body, "dueDate"),
    requesterId,
    assigneeIds,
  });
  return respond(result, 201);
});
