# Mobile API (v1)

HTTP API for the native (Expo iOS/Android) app. It exposes the same request-pipeline operations as the web
app's server actions — the logic is shared (`lib/requests/service.ts`), so permissions, validation, emails and
error messages are identical.

Base URL: `https://<site>/api/mobile/v1` (locally `http://localhost:3000/api/mobile/v1`).

## Authentication

1. The app signs in with `@supabase/supabase-js` against the same Supabase project as the web app, using the
   **publishable key** (`NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`). Accounts are
   invite-only; the app uses the normal password / email-link sign-in, never sign-up.
2. Every API call sends the current access token:

   ```http
   Authorization: Bearer <session.access_token>
   Content-Type: application/json
   ```

3. Let supabase-js refresh the session (`autoRefreshToken: true`, `AppState` start/stop auto refresh) and always
   send the latest `access_token`. On a `401`, refresh once and retry; if it is still `401`, sign the user out.

The server verifies the token's signature and expiry (`auth.getClaims`), then loads the user exactly like the
web app does: a deactivated account, or one with no profile, gets `401`; preset admins (`ADMIN_EMAILS`) are
promoted automatically. All database access is made **as the user** (publishable key + their token), so
row-level security applies exactly as on the web. Cookies are ignored on these routes (so there is no CSRF
surface), and they are not redirected to the login page.

No CORS headers are sent: the API is for native clients, not browsers (Expo web would need CORS added).

## Conventions

- Request and response bodies are JSON. Send `{}` (or no body) when an endpoint takes no input.
- Every response body is either a success or an error:

  ```ts
  type ApiSuccess<T = {}> = { ok: true } & T;
  type ApiError = { ok: false; error: string }; // `error` is a human-readable message, safe to show
  ```

- Ids are UUIDs. Dates are `YYYY-MM-DD`; timestamps are ISO 8601 strings.
- Responses carry `Cache-Control: private, no-store`.

### Status codes

| Status | Meaning |
| --- | --- |
| `200` | Success. |
| `201` | Created (new request, comment, registered attachment). |
| `400` | Malformed body (not JSON, wrong type) or a validation error (`"Tell us what you need."`). |
| `401` | Missing, invalid or expired token, or the account is deactivated. Body: `{ ok: false, error: "Sign in again." }` plus `WWW-Authenticate: Bearer`. |
| `403` | Not allowed (e.g. `"Only this board's team can change requests."`). Row-level security can't tell "doesn't exist" from "not yours", so writes to a request you can't see also return `403`. |
| `404` | Not found / not visible to you, or an `[id]` in the path that isn't a UUID (`"Not found."`). |
| `405` | Method not supported on that path (empty body). |
| `409` | Conflict: the request already has the maximum number of files. |
| `500` | Unexpected server or database error (`"Something went wrong."` or the database message). |

## Shared types

```ts
type RequestStatus = "new" | "waiting" | "in_progress" | "creative_review" | "completed" | "cancelled";
// Display names: Not Started, On Hold, In Progress, In Review, Completed, Cancelled
type RequestPriority = "low" | "normal" | "high" | "urgent"; // "urgent" can't be chosen when submitting

type RequestComment = {
  id: string;
  body: string;
  authorId: string | null;
  isInternal: boolean; // team-only note
  kind: "comment" | "status_change"; // status_change rows are written automatically
  createdAt: string;
};

type RequestAttachment = {
  id: string;
  fileName: string;
  fileSize: number | null;
  uploadedBy: string | null;
  createdAt: string;
};

type RequestItem = {
  id: string;
  boardId: string;
  number: number;
  code: string; // "F9-1001"
  title: string;
  description: string | null;
  status: RequestStatus;
  priority: RequestPriority;
  requestType: string | null; // a request_types.key
  dueDate: string | null; // YYYY-MM-DD
  requesterId: string | null;
  createdBy: string | null;
  sortOrder: number;
  completedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  assigneeIds: string[];
  comments: RequestComment[]; // oldest first; requesters never see internal notes
  attachments: RequestAttachment[]; // oldest first
};
```

Limits: up to **10** files per request, **50 MB** each. Titles are cut to 160 characters, descriptions and
comments to 4000, category names to 60, phone numbers to 40.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/me` | Current user |
| POST | `/requests` | Submit a request |
| GET | `/requests/{id}` | One request with conversation and files |
| PATCH | `/requests/{id}` | Edit a request |
| DELETE | `/requests/{id}` | Delete a request |
| POST | `/requests/{id}/assignees` | Assign / unassign someone |
| POST | `/requests/{id}/archive` | Archive / restore |
| POST | `/requests/{id}/comments` | Post a comment or internal note |
| POST | `/requests/{id}/read` | Mark the conversation read |
| POST | `/requests/{id}/attachments/upload-target` | Upload step 1: get a signed upload token |
| POST | `/requests/{id}/attachments` | Upload step 3: register the uploaded file |
| POST | `/requests/{id}/attachments/notify` | Upload step 4: email about the batch |
| GET | `/attachments/{id}` | Signed URL to open/download a file |
| DELETE | `/attachments/{id}` | Delete a file |
| POST | `/boards/{id}/archive-closed` | Archive all completed/cancelled requests on a board |
| GET | `/boards/{id}/satisfaction` | Requester happiness on a board (week, month, year to date) |
| GET | `/analytics/ratings` | Every satisfaction rating, for all-boards analytics (admins) |
| POST | `/request-types` | Add a request category |
| PATCH | `/people/{id}/phone` | Set a phone number |

All endpoints can also return `401`, `404` (bad id in path) and `500` as described above; the lists below give the
other errors each one can return.

### GET `/me`

```ts
type MeResponse = {
  ok: true;
  user: {
    id: string;
    email: string;
    name: string; // full name, or the part of the email before "@"
    role: "admin" | "member";
    isAdmin: boolean; // admins see every board
    webAnalytics: boolean; // may open web analytics (not in the mobile API yet)
  };
};
```

### POST `/requests`

Same rules as the web form. Board team members (and admins) may set `requesterId` and `assigneeIds`; for
anyone else those are ignored and the requester is the caller. New requests start in `new` at the top of the
board, and the team gets an email.

```ts
type SubmitRequestBody = {
  boardId: string; // required
  title: string; // required, non-empty
  description: string; // required, non-empty
  requestType?: string; // request_types.key
  priority?: "low" | "normal" | "high"; // anything else (incl. "urgent") becomes "normal"
  dueDate?: string; // YYYY-MM-DD; anything else is ignored
  requesterId?: string; // team only: on someone else's behalf
  assigneeIds?: string[]; // team only
};

// 201
type SubmitRequestResponse = {
  ok: true;
  id: string;
  code: string; // "F9-1001"
  /** Set when the request was created but assigning teammates failed. */
  assignError?: string;
};
```

Errors: `400` `"Tell us what you need."`, `"Add some details so the team knows what to make."`; `403` `"You don't
have access to submit requests on this board."`.

### GET `/requests/{id}`

```ts
type GetRequestResponse = { ok: true; request: RequestItem };
```

Errors: `404` `"That request isn't available."` (doesn't exist or not visible to you).

### PATCH `/requests/{id}`

Board team only. Send only the fields to change. Setting `status: "completed"` emails the requester a
completion note and satisfaction survey.

```ts
type RequestPatchBody = Partial<{
  title: string; // non-empty
  description: string | null; // "" or null clears it
  status: RequestStatus;
  priority: RequestPriority;
  requestType: string | null; // null clears
  dueDate: string | null; // YYYY-MM-DD; null (or an invalid date) clears
  sortOrder: number; // position within its status column
  requesterId: string;
}>;

type Response = { ok: true };
```

Errors: `400` `"Title can't be empty."`, `"Unknown status."`, `"Unknown priority."`; `403` `"Only this board's
team can change requests."`. An empty patch is a no-op `200`.

### DELETE `/requests/{id}`

Board team only. Deletes the request, its conversation and its files.

`{ ok: true }` · Errors: `403` `"Only this board's team can do that."`.

### POST `/requests/{id}/assignees`

Board team only. The person must be on the request's board. Assigning emails the assignee; assigning someone
already assigned is a no-op `200`.

```ts
type AssigneeBody = { userId: string; assign: boolean };
type Response = { ok: true };
```

Errors: `403` `"Only this board's team can assign people."`, `"That person isn't on this board."`.

### POST `/requests/{id}/archive`

Board team only.

```ts
type ArchiveBody = { archived?: boolean }; // default true; false restores it
type Response = { ok: true };
```

Errors: `403` `"Only this board's team can archive requests."`.

### POST `/requests/{id}/comments`

Anyone who can see the request may comment; only the board team may post `isInternal` notes (a requester
sending `isInternal: true` gets `403`). Emails go to the other side
(team ↔ requester) and assignees, as on the web.

```ts
type CommentBody = { body: string; isInternal?: boolean };
type Response = { ok: true }; // 201
```

Errors: `400` `"Write a comment first."`; `403` `"You can't post on this request."`.

### POST `/requests/{id}/read`

Records that the user has seen the conversation (clears the unread badge on web and mobile). No body.

`{ ok: true }`

### Uploading files

Files go straight from the device to Supabase Storage with a one-time signed upload token; the API only hands
out the token and records the result.

1. **POST `/requests/{id}/attachments/upload-target`** for each file:

   ```ts
   type UploadTargetBody = { fileName: string; fileSize: number }; // bytes
   type UploadTargetResponse = { ok: true; bucket: string; path: string; token: string };
   ```

   Errors: `400` `"<name> is larger than 50 MB."`; `403` `"You can't add files to this request."`;
   `409` `"Requests can have up to 10 files."`.

2. **Upload the bytes** with supabase-js (signed in as the user):

   ```ts
   await supabase.storage.from(bucket).uploadToSignedUrl(path, token, fileBody, { contentType });
   ```

   (`fileBody` can be an `ArrayBuffer`, e.g. from `expo-file-system`.) The token is single-use and expires
   after a couple of hours.

3. **POST `/requests/{id}/attachments`** to register it:

   ```ts
   type RegisterAttachmentBody = {
     path: string; // exactly as returned in step 1
     fileName: string; // original name, shown in the UI
     fileSize: number;
     contentType?: string | null;
   };
   type Response = { ok: true }; // 201
   ```

   Errors: `400` `"Upload path doesn't match the request."`, `"File is too large."`; `403` if you can't see
   the request.

4. **POST `/requests/{id}/attachments/notify`** once, after the whole batch, with the names that uploaded
   successfully. Sends one email. Only files this user registered on this request in the last 10 minutes are
   named; others are ignored.

   ```ts
   type NotifyBody = { fileNames: string[] };
   type Response = { ok: true };
   ```

   Errors: `403` `"You can't post on this request."`.

### GET `/attachments/{id}`

A short-lived signed URL for a file on a request you can see. Open it in a viewer / `WebBrowser`, or download
it with `expo-file-system`. Add `?download=1` to get a URL that serves the file as an attachment.

```ts
type AttachmentUrlResponse = {
  ok: true;
  url: string;
  fileName: string;
  contentType: string | null;
  expiresIn: number; // seconds (300)
};
```

Errors: `404` `"File not found"`; `500` `"Could not open the file"`.

(The web app's `/api/attachments/{id}` redirect is cookie-only; mobile uses this endpoint.)

### DELETE `/attachments/{id}`

Board team only.

`{ ok: true }` · Errors: `403` `"Only this board's team can delete files."`.

### POST `/boards/{id}/archive-closed`

Board team only. Archives every completed or cancelled request on the board that isn't archived yet.

```ts
type Response = { ok: true; count: number };
```

For someone who can't work the board this succeeds with `count: 0` (row-level security filters the rows).

### GET `/boards/{id}/satisfaction`

Anyone who can open the board. The averages behind "Requester happiness" on the web board analytics page; single
answers are never returned.

```ts
type Period = { average: number | null; responses: number };
type Response = { ok: true; pulse: { week: Period; month: Period; ytd: Period } };
```

Errors: `404` when the user can't open the board.

### GET `/analytics/ratings`

Admins only. Every answered rating, which the app filters by board and period like the web's all-boards analytics.

```ts
type Response = { ok: true; ratings: { boardId: string; rating: number; respondedAt: string }[] };
```

Errors: `403` `"Only admins can see analytics across all boards."`.

The rest of ticket analytics (completions, turnaround, open work) is computed in the app from the same tables the
web reads, under row-level security.

### POST `/request-types`

Categories are shared by every board and only **admins** can add them (row-level security). Adding a name
that already exists returns the existing category (and re-activates it, for admins).

```ts
type RequestTypeBody = { name: string };
type Response = { ok: true; key: string; name: string };
```

Errors: `400` `"Category names need at least 2 characters."`, `"Use letters or numbers in the category name."`;
`403` `"Only board members can add categories."`.

### PATCH `/people/{id}/phone`

Your own number, or anyone's if you're an admin.

```ts
type PhoneBody = { phone: string | null }; // "" or null clears it
type Response = { ok: true; phone: string | null };
```

Errors: `400` `"Enter a phone number like 503-555-0100."`; `403` `"Only admins can edit someone else's phone
number."`.

## Reading lists (boards, requests, people, categories)

There are no list endpoints in v1. The web app reads these as the signed-in user under row-level security, so
the mobile app can run the same queries with its own supabase-js client (see `lib/requests/data.ts`):

| Data | Query |
| --- | --- |
| My boards | `from("boards").select("id, name, slug, description, logo_path, logo_light_path, logo_dark_tint, logo_light_tint").order("name")` |
| Board role | `rpc("board_access", { target_board })`, `rpc("can_work_board", { target_board })` (true = team) |
| Requests on a board | `from("requests").select(<REQUEST_SELECT>).eq("board_id", id).is("archived_at", null)` — requesters only get their own |
| People | `from("profiles").select("id, email, full_name, phone, role, is_active")` |
| Board team | `from("board_members").select("user_id").eq("board_id", id)` plus admins |
| Categories | `from("request_types").select("key, name").eq("is_active", true).order("sort_order").order("name")` |
| Read marks | `from("request_reads").select("request_id, last_read_at")`, `profiles.comments_seen_since` |

Dedicated endpoints for these may be added later if the app needs server-side shaping.

## Later (not in v1)

- Admin: users, invitations, roles, boards and board access (`app/(app)/admin`).
- Web analytics, Meta ads and Clarity (`app/(app)/web`); `/me` only reports whether the user has access.
- Security scans (`app/(app)/admin/security`).
- Survey answering, account / display-name changes, push notifications.
