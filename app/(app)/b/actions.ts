"use server";

import { refresh } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { publicOrigin } from "@/lib/request-origin";
import * as service from "@/lib/requests/service";
import type { ServiceContext, ServiceResult } from "@/lib/requests/service";
import type { RequestItem } from "@/lib/requests/types";
import { createClient } from "@/lib/supabase/server";

// The logic lives in lib/requests/service.ts, shared with the mobile API
// (app/api/mobile/v1). These actions add the cookie session and refresh the
// page after a change.
export type ActionResult<T = object> = service.ActionResult<T>;
export type SubmitRequestInput = service.SubmitRequestInput;
export type RequestPatch = service.RequestPatch;

async function context(): Promise<ServiceContext> {
  const user = await getCurrentUser();
  if (!user) throw new Error("You are signed out. Please sign in again.");
  return { user, supabase: await createClient(), origin: await publicOrigin() };
}

/**
 * Runs a service call as the signed-in user. On success, `refreshPage`
 * re-renders the current page with the change. The HTTP status meant for the
 * mobile API is dropped so the action's result keeps its shape.
 */
async function run<T extends object>(
  call: (ctx: ServiceContext) => Promise<ServiceResult<T>>,
  refreshPage: boolean,
): Promise<ActionResult<T>> {
  let ctx: ServiceContext;
  try {
    ctx = await context();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Something went wrong." };
  }
  const result = await call(ctx);
  if (!result.ok) return { ok: false, error: result.error };
  if (refreshPage) refresh();
  return result;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export async function submitRequestAction(input: SubmitRequestInput): Promise<ActionResult<{ id: string; code: string; assignError?: string }>> {
  return run((ctx) => service.submitRequest(ctx, input), true);
}

export async function updateRequestAction(requestId: string, patch: RequestPatch): Promise<ActionResult> {
  return run((ctx) => service.updateRequest(ctx, requestId, patch), true);
}

export async function toggleAssigneeAction(requestId: string, userId: string, assign: boolean): Promise<ActionResult> {
  return run((ctx) => service.toggleAssignee(ctx, requestId, userId, assign), true);
}

export async function setArchivedAction(requestId: string, archived: boolean): Promise<ActionResult> {
  return run((ctx) => service.setArchived(ctx, requestId, archived), true);
}

/** Moves every completed or cancelled request on the board into the archive. */
export async function archiveClosedAction(boardId: string): Promise<ActionResult<{ count: number }>> {
  return run((ctx) => service.archiveClosed(ctx, boardId), true);
}

export async function deleteRequestAction(requestId: string): Promise<ActionResult> {
  return run((ctx) => service.deleteRequest(ctx, requestId), true);
}

/** Full details (conversation, files) for a request the board loaded as a summary. */
export async function getRequestAction(requestId: string): Promise<ActionResult<{ request: RequestItem }>> {
  return run((ctx) => service.getRequest(ctx, requestId), false);
}

// ---------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------

/** Records that the signed-in user has seen a request's conversation (clears its unread badge). */
export async function markRequestReadAction(requestId: string): Promise<ActionResult> {
  return run((ctx) => service.markRequestRead(ctx, requestId), false);
}

export async function addCommentAction(requestId: string, body: string, isInternal = false): Promise<ActionResult> {
  return run((ctx) => service.addComment(ctx, requestId, body, isInternal), true);
}

// ---------------------------------------------------------------------------
// Request types
// ---------------------------------------------------------------------------

export async function createRequestTypeAction(name: string): Promise<ActionResult<{ key: string; name: string }>> {
  return run((ctx) => service.createRequestType(ctx, name), true);
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export async function updatePhoneAction(userId: string, phone: string): Promise<ActionResult<{ phone: string | null }>> {
  return run((ctx) => service.updatePhone(ctx, userId, phone), true);
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

/** Returns a one-time upload URL after checking the user can see the request. */
export async function createUploadTargetAction(
  requestId: string,
  fileName: string,
  fileSize: number,
): Promise<ActionResult<{ path: string; token: string }>> {
  return run((ctx) => service.createUploadTarget(ctx, requestId, fileName, fileSize), false);
}

export async function registerAttachmentAction(input: service.RegisterAttachmentInput): Promise<ActionResult> {
  return run((ctx) => service.registerAttachment(ctx, input), false);
}

/** One email per upload batch, sent after all files are in. */
export async function notifyAttachmentsAction(requestId: string, fileNames: string[]): Promise<ActionResult> {
  return run((ctx) => service.notifyAttachments(ctx, requestId, fileNames), true);
}

export async function deleteAttachmentAction(attachmentId: string): Promise<ActionResult> {
  return run((ctx) => service.deleteAttachment(ctx, attachmentId), true);
}
