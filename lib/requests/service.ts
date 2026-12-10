import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CurrentUser } from "@/lib/current-user";
import { notify } from "@/lib/email/notify";
import {
  ATTACHMENT_BUCKET,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  REQUEST_PRIORITIES,
  REQUEST_STATUSES,
  isOneOf,
  requestCode,
} from "@/lib/requests/constants";
import { getRequest as loadRequest } from "@/lib/requests/data";
import type { RequestItem } from "@/lib/requests/types";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The request pipeline's mutations, shared by the web app's server actions
 * (app/(app)/b/actions.ts) and the mobile API (app/api/mobile/v1). Callers
 * resolve who is signed in and pass a Supabase client acting as that person
 * (RLS applies); these functions never touch cookies, headers, or the router
 * cache. Server actions call `refresh()` themselves after a success.
 */
export type ServiceContext = {
  user: CurrentUser;
  /** Acting as `user`, so row-level security applies. */
  supabase: SupabaseClient;
  /** Public site URL for links in emails (see lib/request-origin.ts). */
  origin: string;
};

/** What the web app's server actions return. */
export type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/** A failure with the HTTP status the mobile API should answer with. */
export type ServiceFailure = { ok: false; error: string; status: number };
export type ServiceResult<T = object> = ({ ok: true } & T) | ServiceFailure;

/** An error whose message is safe to show, with an HTTP status for the API. */
export class ServiceError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const badRequest = (message: string) => new ServiceError(message, 400);
const forbidden = (message: string) => new ServiceError(message, 403);
const notFound = (message: string) => new ServiceError(message, 404);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function date(value: unknown) {
  return typeof value === "string" && DATE_RE.test(value) ? value : null;
}

function fail(error: unknown): ServiceFailure {
  if (error instanceof ServiceError) return { ok: false, error: error.message, status: error.status };
  return { ok: false, error: error instanceof Error ? error.message : "Something went wrong.", status: 500 };
}

function statusForDbError(code: string | undefined) {
  if (code === "42501") return 403; // row-level security
  if (code?.startsWith("22") || code?.startsWith("23")) return 400; // bad value / constraint
  return 500;
}

function check(error: { message: string; code?: string } | null, friendly?: string) {
  if (error) throw new ServiceError(friendly ?? error.message, statusForDbError(error.code));
}

/** RLS hides requests you can't work on, so "no row" means no permission. */
async function requireWorkableRequest(supabase: SupabaseClient, requestId: string) {
  const { data, error } = await supabase.rpc("can_work_request", { target: requestId });
  check(error);
  if (!data) throw forbidden("Only this board's team can do that.");
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export type SubmitRequestInput = {
  boardId: string;
  title: string;
  requestType?: string;
  priority?: string;
  dueDate?: string;
  description?: string;
  /** Team only: create the request on someone else's behalf. */
  requesterId?: string;
  /** Team only: assign teammates as the request is created. */
  assigneeIds?: string[];
};

export async function submitRequest(
  { user, supabase, origin }: ServiceContext,
  input: SubmitRequestInput,
): Promise<ServiceResult<{ id: string; code: string; assignError?: string }>> {
  try {
    const title = text(input.title, 160);
    if (!title) throw badRequest("Tell us what you need.");
    const description = text(input.description, 4000);
    if (!description) throw badRequest("Add some details so the team knows what to make.");

    const { data: canWork } = await supabase.rpc("can_work_board", { target_board: input.boardId });
    const requesterId = canWork && input.requesterId ? input.requesterId : user.id;

    // New requests land at the top of Not Started.
    const { data: first } = await supabase
      .from("requests")
      .select("sort_order")
      .eq("board_id", input.boardId)
      .eq("status", "new")
      .order("sort_order", { ascending: true })
      .limit(1)
      .maybeSingle();

    const { data, error } = await supabase
      .from("requests")
      .insert({
        board_id: input.boardId,
        title,
        description,
        priority: isOneOf(REQUEST_PRIORITIES, input.priority) && input.priority !== "urgent" ? input.priority : "normal",
        request_type: input.requestType || null,
        due_date: date(input.dueDate),
        requester_id: requesterId,
        created_by: user.id,
        sort_order: (first?.sort_order ?? 1024) - 1024,
      })
      .select("id, number")
      .single();
    check(error, error?.code === "42501" ? "You don't have access to submit requests on this board." : undefined);

    notify({ kind: "created", requestId: data!.id, actorId: user.id }, origin);

    // The request exists either way; a failed assignment is reported, not rolled back.
    const assigneeIds = canWork ? [...new Set((input.assigneeIds ?? []).filter((id) => typeof id === "string" && id))] : [];
    if (assigneeIds.length) {
      const { error: assignError } = await supabase
        .from("request_assignees")
        .insert(assigneeIds.map((userId) => ({ request_id: data!.id, user_id: userId, assigned_by: user.id })));
      if (assignError) {
        return {
          ok: true,
          id: data!.id as string,
          code: requestCode(data!.number as number),
          assignError: "The request was created, but assigning teammates failed. Assign them from the request.",
        };
      }
      for (const assigneeId of assigneeIds) notify({ kind: "assigned", requestId: data!.id, actorId: user.id, assigneeId }, origin);
    }
    return { ok: true, id: data!.id as string, code: requestCode(data!.number as number) };
  } catch (error) {
    return fail(error);
  }
}

export type RequestPatch = Partial<{
  title: string;
  description: string;
  status: string;
  priority: string;
  requestType: string | null;
  dueDate: string | null;
  sortOrder: number;
  requesterId: string;
}>;

export async function updateRequest({ user, supabase, origin }: ServiceContext, requestId: string, patch: RequestPatch): Promise<ServiceResult> {
  try {
    const update: Record<string, unknown> = {};
    if ("title" in patch) {
      const title = text(patch.title, 160);
      if (!title) throw badRequest("Title can't be empty.");
      update.title = title;
    }
    if ("description" in patch) update.description = text(patch.description, 4000);
    if ("status" in patch) {
      if (!isOneOf(REQUEST_STATUSES, patch.status)) throw badRequest("Unknown status.");
      update.status = patch.status;
    }
    if ("priority" in patch) {
      if (!isOneOf(REQUEST_PRIORITIES, patch.priority)) throw badRequest("Unknown priority.");
      update.priority = patch.priority;
    }
    if ("requestType" in patch) update.request_type = patch.requestType || null;
    if ("dueDate" in patch) update.due_date = date(patch.dueDate);
    if ("sortOrder" in patch && Number.isFinite(patch.sortOrder)) update.sort_order = patch.sortOrder;
    if ("requesterId" in patch && patch.requesterId) update.requester_id = patch.requesterId;
    if (!Object.keys(update).length) return { ok: true };

    const { data: before } = await supabase.from("requests").select("status").eq("id", requestId).maybeSingle();
    const { data: updated, error } = await supabase.from("requests").update(update).eq("id", requestId).select("id");
    check(error);
    if (!updated?.length) throw forbidden("Only this board's team can change requests.");

    // Completion is the one status change the requester is waiting on.
    if (update.status === "completed" && before?.status !== "completed") {
      notify({ kind: "completed", requestId, actorId: user.id }, origin);
    }
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function toggleAssignee(
  { user, supabase, origin }: ServiceContext,
  requestId: string,
  userId: string,
  assign: boolean,
): Promise<ServiceResult> {
  try {
    if (assign) {
      const { error } = await supabase.from("request_assignees").insert({ request_id: requestId, user_id: userId, assigned_by: user.id });
      if (error?.code === "23505") return { ok: true }; // already assigned
      check(
        error,
        error?.code === "42501" ? (error.message.includes("not on this board") ? "That person isn't on this board." : "Only this board's team can assign people.") : undefined,
      );
      notify({ kind: "assigned", requestId, actorId: user.id, assigneeId: userId }, origin);
    } else {
      const { error } = await supabase.from("request_assignees").delete().eq("request_id", requestId).eq("user_id", userId);
      check(error);
    }
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function setArchived({ supabase }: ServiceContext, requestId: string, archived: boolean): Promise<ServiceResult> {
  try {
    const { data, error } = await supabase
      .from("requests")
      .update({ archived_at: archived ? new Date().toISOString() : null })
      .eq("id", requestId)
      .select("id");
    check(error);
    if (!data?.length) throw forbidden("Only this board's team can archive requests.");
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

/** Moves every completed or cancelled request on the board into the archive. */
export async function archiveClosed({ supabase }: ServiceContext, boardId: string): Promise<ServiceResult<{ count: number }>> {
  try {
    const { data, error } = await supabase
      .from("requests")
      .update({ archived_at: new Date().toISOString() })
      .eq("board_id", boardId)
      .in("status", ["completed", "cancelled"])
      .is("archived_at", null)
      .select("id");
    check(error);
    return { ok: true, count: data?.length ?? 0 };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteRequest({ supabase }: ServiceContext, requestId: string): Promise<ServiceResult> {
  try {
    await requireWorkableRequest(supabase, requestId);
    const { data: files } = await supabase.from("request_attachments").select("storage_path").eq("request_id", requestId);
    const { error } = await supabase.from("requests").delete().eq("id", requestId);
    check(error);
    if (files?.length) {
      await createAdminClient().storage.from(ATTACHMENT_BUCKET).remove(files.map((f) => f.storage_path));
    }
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

/** Full details (conversation, files) for a request the user can see. */
export async function getRequest({ supabase }: ServiceContext, requestId: string): Promise<ServiceResult<{ request: RequestItem }>> {
  try {
    const request = await loadRequest(requestId, supabase);
    if (!request) throw notFound("That request isn't available.");
    return { ok: true, request };
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------

/** Records that the signed-in user has seen a request's conversation (clears its unread badge). */
export async function markRequestRead({ user, supabase }: ServiceContext, requestId: string): Promise<ServiceResult> {
  try {
    const { error } = await supabase
      .from("request_reads")
      .upsert({ user_id: user.id, request_id: requestId, last_read_at: new Date().toISOString() }, { onConflict: "user_id,request_id" });
    check(error);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function addComment({ user, supabase, origin }: ServiceContext, requestId: string, body: string, isInternal = false): Promise<ServiceResult> {
  try {
    const clean = text(body, 4000);
    if (!clean) throw badRequest("Write a comment first.");
    const { error } = await supabase
      .from("request_comments")
      .insert({ request_id: requestId, author_id: user.id, body: clean, is_internal: isInternal });
    check(error, error?.code === "42501" ? "You can't post on this request." : undefined);
    notify({ kind: "comment", requestId, actorId: user.id, body: clean, isInternal: Boolean(isInternal) }, origin);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Request types
// ---------------------------------------------------------------------------

export async function createRequestType({ supabase }: ServiceContext, name: string): Promise<ServiceResult<{ key: string; name: string }>> {
  try {
    const clean = text(name, 60);
    if (!clean || clean.length < 2) throw badRequest("Category names need at least 2 characters.");
    const key = clean
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50);
    if (!key) throw badRequest("Use letters or numbers in the category name.");

    const { data: existing } = await supabase.from("request_types").select("key, name, is_active").eq("key", key).maybeSingle();
    if (existing) {
      if (!existing.is_active) await supabase.from("request_types").update({ is_active: true }).eq("key", key);
      return { ok: true, key: existing.key, name: existing.name };
    }
    const { error } = await supabase.from("request_types").insert({ key, name: clean, sort_order: 500 });
    check(error, error?.code === "42501" ? "Only board members can add categories." : undefined);
    return { ok: true, key, name: clean };
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export async function updatePhone({ user }: ServiceContext, userId: string, phone: string): Promise<ServiceResult<{ phone: string | null }>> {
  try {
    if (!user.isAdmin && user.id !== userId) throw forbidden("Only admins can edit someone else's phone number.");
    const clean = text(phone, 40);
    if (clean && !/^[0-9+().\-\s x]{7,40}$/i.test(clean)) throw badRequest("Enter a phone number like 503-555-0100.");
    const { error } = await createAdminClient().from("profiles").update({ phone: clean }).eq("id", userId);
    check(error);
    return { ok: true, phone: clean };
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

let bucketReady = false;

async function ensureBucket() {
  if (bucketReady) return;
  const storage = createAdminClient().storage;
  const { data } = await storage.getBucket(ATTACHMENT_BUCKET);
  if (!data) {
    const { error } = await storage.createBucket(ATTACHMENT_BUCKET, { public: false, fileSizeLimit: MAX_ATTACHMENT_BYTES });
    if (error && !/already exists/i.test(error.message)) throw new Error(error.message);
  }
  bucketReady = true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `path` is `<requestId>/<uuid>-<safe name>` with no traversal. */
function attachmentPathFor(requestId: string, path: string) {
  if (typeof requestId !== "string" || typeof path !== "string" || !UUID_RE.test(requestId)) return false;
  const prefix = `${requestId}/`;
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  return /^[0-9a-f-]{36}-[\w.\- ]{1,120}$/i.test(rest) && !rest.includes("..") && UUID_RE.test(rest.slice(0, 36));
}

/** Returns a one-time upload URL after checking the user can see the request. */
export async function createUploadTarget(
  { supabase }: ServiceContext,
  requestId: string,
  fileName: string,
  fileSize: number,
): Promise<ServiceResult<{ path: string; token: string }>> {
  try {
    if (fileSize > MAX_ATTACHMENT_BYTES) throw badRequest(`${fileName} is larger than 50 MB.`);
    const { data: canView } = await supabase.rpc("can_view_request", { target: requestId });
    if (!canView) throw forbidden("You can't add files to this request.");
    const { count } = await supabase
      .from("request_attachments")
      .select("id", { count: "exact", head: true })
      .eq("request_id", requestId);
    if ((count ?? 0) >= MAX_ATTACHMENTS) throw new ServiceError(`Requests can have up to ${MAX_ATTACHMENTS} files.`, 409);

    await ensureBucket();
    const safeName = fileName.replace(/[^\w.\- ]+/g, "_").replace(/\.{2,}/g, ".").slice(-120) || "file";
    const path = `${requestId}/${randomUUID()}-${safeName}`;
    const { data, error } = await createAdminClient().storage.from(ATTACHMENT_BUCKET).createSignedUploadUrl(path);
    if (error) throw new Error(error.message);
    return { ok: true, path, token: data!.token };
  } catch (error) {
    return fail(error);
  }
}

export type RegisterAttachmentInput = {
  requestId: string;
  path: string;
  fileName: string;
  fileSize: number;
  contentType: string | null;
};

export async function registerAttachment({ user, supabase }: ServiceContext, input: RegisterAttachmentInput): Promise<ServiceResult> {
  try {
    // Must be the exact shape createUploadTarget hands out, so a row can
    // never point at (and later expose or delete) another request's file.
    if (!attachmentPathFor(input.requestId, input.path)) throw badRequest("Upload path doesn't match the request.");
    if (!Number.isFinite(input.fileSize) || input.fileSize < 0 || input.fileSize > MAX_ATTACHMENT_BYTES) throw badRequest("File is too large.");
    const { error } = await supabase.from("request_attachments").insert({
      request_id: input.requestId,
      file_name: input.fileName.slice(0, 255),
      file_size: input.fileSize,
      content_type: typeof input.contentType === "string" ? input.contentType.slice(0, 200) : null,
      storage_path: input.path,
      uploaded_by: user.id,
    });
    check(error);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

/** One email per upload batch, sent after all files are in. */
export async function notifyAttachments({ user, supabase, origin }: ServiceContext, requestId: string, fileNames: string[]): Promise<ServiceResult> {
  try {
    const { data: canView } = await supabase.rpc("can_view_request", { target: requestId });
    if (!canView) throw forbidden("You can't post on this request.");
    // Name only files this person actually uploaded here in the last few
    // minutes, never names supplied by the client (they'd go out in emails).
    const wanted = new Set((Array.isArray(fileNames) ? fileNames : []).map((name) => String(name)));
    const { data: recent } = await supabase
      .from("request_attachments")
      .select("file_name")
      .eq("request_id", requestId)
      .eq("uploaded_by", user.id)
      .gte("created_at", new Date(Date.now() - 10 * 60_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(20);
    const names = [...new Set((recent ?? []).map((row) => row.file_name as string).filter((name) => wanted.has(name)))].slice(0, 10);
    if (names.length) {
      notify({ kind: "attachments", requestId, actorId: user.id, fileNames: names }, origin);
    }
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteAttachment({ supabase }: ServiceContext, attachmentId: string): Promise<ServiceResult> {
  try {
    const { data, error } = await supabase.from("request_attachments").delete().eq("id", attachmentId).select("storage_path");
    check(error);
    if (!data?.length) throw forbidden("Only this board's team can delete files.");
    await createAdminClient().storage.from(ATTACHMENT_BUCKET).remove(data.map((row) => row.storage_path));
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

/**
 * A short-lived signed URL for an attachment, if `supabase` (acting as the
 * user, RLS applies) can see its request. Used by the web download route and
 * the mobile API. With `download`, the URL makes the browser save the file.
 */
export async function attachmentSignedUrl(
  supabase: SupabaseClient,
  attachmentId: string,
  options: { download?: boolean; expiresIn?: number } = {},
): Promise<ServiceResult<{ url: string; fileName: string; contentType: string | null; expiresIn: number }>> {
  try {
    const expiresIn = options.expiresIn ?? 60;
    const { data: attachment } = await supabase
      .from("request_attachments")
      .select("storage_path, file_name, content_type")
      .eq("id", attachmentId)
      .maybeSingle();
    if (!attachment) throw notFound("File not found");
    const { data, error } = await createAdminClient()
      .storage.from(ATTACHMENT_BUCKET)
      .createSignedUrl(attachment.storage_path, expiresIn, options.download ? { download: attachment.file_name } : undefined);
    if (error || !data) throw new ServiceError("Could not open the file", 500);
    return {
      ok: true,
      url: data.signedUrl,
      fileName: attachment.file_name as string,
      contentType: (attachment.content_type as string | null) ?? null,
      expiresIn,
    };
  } catch (error) {
    return fail(error);
  }
}
