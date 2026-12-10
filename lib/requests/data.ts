import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { boardLogoUrl, requestCode } from "./constants";
import type { Board, Person, ReadMarks, RequestItem, RequestType } from "./types";

type Row = Record<string, unknown>;

export class MissingSchemaError extends Error {}

function check(error: { code?: string; message: string } | null) {
  if (!error) return;
  if (error.code === "42P01" || error.code === "PGRST205") throw new MissingSchemaError(error.message);
  throw new Error(error.message);
}

const REQUEST_SELECT = `id, board_id, number, title, description, status, priority, request_type, due_date, requester_id,
  created_by, sort_order, completed_at, archived_at, created_at, updated_at,
  request_assignees(user_id),
  request_comments(id, body, author_id, is_internal, kind, created_at),
  request_attachments(id, file_name, file_size, uploaded_by, created_at)`;

export function mapRequest(row: Row): RequestItem {
  return {
    id: row.id as string,
    boardId: row.board_id as string,
    number: row.number as number,
    code: requestCode(row.number as number),
    title: row.title as string,
    description: (row.description as string) ?? null,
    status: row.status as RequestItem["status"],
    priority: row.priority as RequestItem["priority"],
    requestType: (row.request_type as string) ?? null,
    dueDate: (row.due_date as string) ?? null,
    requesterId: (row.requester_id as string) ?? null,
    createdBy: (row.created_by as string) ?? null,
    sortOrder: Number(row.sort_order ?? 0),
    completedAt: (row.completed_at as string) ?? null,
    archivedAt: (row.archived_at as string) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    assigneeIds: ((row.request_assignees as Row[]) ?? []).map((a) => a.user_id as string),
    comments: ((row.request_comments as Row[]) ?? [])
      .map((c) => ({
        id: c.id as string,
        body: c.body as string,
        authorId: (c.author_id as string) ?? null,
        isInternal: Boolean(c.is_internal),
        kind: (c.kind as "comment" | "status_change") ?? "comment",
        createdAt: c.created_at as string,
      }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    attachments: ((row.request_attachments as Row[]) ?? [])
      .map((a) => ({
        id: a.id as string,
        fileName: a.file_name as string,
        fileSize: a.file_size === null || a.file_size === undefined ? null : Number(a.file_size),
        uploadedBy: (a.uploaded_by as string) ?? null,
        createdAt: a.created_at as string,
      }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

/** Requests on a board visible to the signed-in user (RLS: the team sees all, requesters see their own). */
export async function listRequests(
  boardId: string,
  options: { requesterId?: string; activeOnly?: boolean } = {},
): Promise<RequestItem[]> {
  const supabase = await createClient();
  let query = supabase
    .from("requests")
    .select(REQUEST_SELECT)
    .eq("board_id", boardId)
    .order("created_at", { ascending: false });
  if (options.requesterId) query = query.eq("requester_id", options.requesterId);
  if (options.activeOnly) query = query.is("archived_at", null);
  const { data, error } = await query;
  check(error);
  return (data ?? []).map(mapRequest);
}

const SUMMARY_SELECT = `id, board_id, number, title, description, status, priority, request_type, due_date, requester_id,
  created_by, sort_order, completed_at, archived_at, created_at, updated_at, request_assignees(user_id)`;

/**
 * Archived requests without their conversation and files — the Archive tab only
 * needs the summary. Full details load when one is opened (see getRequestAction).
 */
export async function listArchivedSummaries(boardId: string): Promise<RequestItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("requests")
    .select(SUMMARY_SELECT)
    .eq("board_id", boardId)
    .not("archived_at", "is", null)
    .order("archived_at", { ascending: false });
  check(error);
  return (data ?? []).map((row) => ({ ...mapRequest(row as Row), partial: true }));
}

/**
 * One request with everything (conversation, files), or null if the user can't see it.
 * Pass `client` to read as someone other than the cookie session (e.g. a mobile bearer token).
 */
export async function getRequest(requestId: string, client?: SupabaseClient): Promise<RequestItem | null> {
  const supabase = client ?? (await createClient());
  const { data, error } = await supabase.from("requests").select(REQUEST_SELECT).eq("id", requestId).maybeSingle();
  check(error);
  return data ? mapRequest(data as Row) : null;
}

export async function listPeople(): Promise<Person[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("id, email, full_name, phone, role, is_active")
    .order("full_name", { ascending: true, nullsFirst: false });
  check(error);
  return (data ?? []).map((p) => ({
    id: p.id,
    email: p.email,
    name: p.full_name || p.email.split("@")[0],
    phone: p.phone ?? null,
    role: p.role === "admin" ? "admin" : "member",
    isActive: p.is_active,
  }));
}

export async function listRequestTypes(): Promise<RequestType[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("request_types")
    .select("key, name")
    .eq("is_active", true)
    .order("sort_order")
    .order("name");
  check(error);
  return data ?? [];
}

const BOARD_SELECT = "id, name, slug, description, logo_path, logo_light_path, logo_dark_tint, logo_light_tint";

type BoardRow = { id: string; name: string; slug: string; description: string | null; logo_path: string | null; logo_light_path: string | null; logo_dark_tint: string | null; logo_light_tint: string | null };

export function mapBoard(row: BoardRow): Board {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    logoDarkUrl: boardLogoUrl(row.logo_path),
    logoLightUrl: boardLogoUrl(row.logo_light_path),
    logoDarkTint: row.logo_dark_tint,
    logoLightTint: row.logo_light_tint,
  };
}

/** Boards the signed-in user can open (row-level security limits this to their boards; admins see all). */
export async function listMyBoards(): Promise<Board[]> {
  const supabase = await createClient();
  const { data: boards, error } = await supabase.from("boards").select(BOARD_SELECT).order("name");
  check(error);
  return (boards ?? []).map(mapBoard);
}

/** A board by its URL slug, or null when the signed-in user isn't a member (admins are members of every board). */
export async function getBoardContext(slug: string): Promise<{ board: Board } | null> {
  const supabase = await createClient();
  const { data: board, error } = await supabase.from("boards").select(BOARD_SELECT).eq("slug", slug).maybeSingle();
  check(error);
  if (!board) return null;
  const { data: access, error: accessError } = await supabase.rpc("board_access", { target_board: board.id });
  check(accessError);
  if (!access) return null;
  return { board: mapBoard(board) };
}

/** Everyone who can work a board: admins plus its active members. */
export async function listBoardPeople(boardId: string, people: Person[]): Promise<Person[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("board_members").select("user_id").eq("board_id", boardId);
  check(error);
  const members = new Set((data ?? []).map((m) => m.user_id));
  return people.filter((person) => person.isActive && (person.role === "admin" || members.has(person.id)));
}

/**
 * When the signed-in user last opened each request, for unread comment badges.
 * Requests they've never opened count from `since`. Missing table (migration
 * not applied yet) means no badges rather than an error.
 */
export async function getReadMarks(userId: string): Promise<ReadMarks> {
  const supabase = await createClient();
  const [{ data: profile }, { data: reads, error }] = await Promise.all([
    supabase.from("profiles").select("comments_seen_since").eq("id", userId).maybeSingle(),
    supabase.from("request_reads").select("request_id, last_read_at"),
  ]);
  if (error) return { since: new Date().toISOString(), reads: {} };
  return {
    since: (profile?.comments_seen_since as string | undefined) ?? new Date().toISOString(),
    reads: Object.fromEntries((reads ?? []).map((r) => [r.request_id as string, r.last_read_at as string])),
  };
}
