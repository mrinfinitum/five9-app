import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import type { ServiceContext, ServiceResult } from "@/lib/requests/service";
import { authenticateMobile } from "./auth";

/** Every mobile API body is `{ ok: true, ... }` or `{ ok: false, error }`. */
export type ApiError = { ok: false; error: string };

const NO_STORE = { "Cache-Control": "private, no-store" };

export function json(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export function apiError(status: number, error: string) {
  return json({ ok: false, error } satisfies ApiError, status);
}

export function unauthorized() {
  return NextResponse.json({ ok: false, error: "Sign in again." } satisfies ApiError, {
    status: 401,
    headers: { ...NO_STORE, "WWW-Authenticate": 'Bearer realm="five9-mobile"' },
  });
}

/** Sends a service result: success as `successStatus`, failure with its own status. */
export function respond<T extends object>(result: ServiceResult<T>, successStatus = 200) {
  if (!result.ok) return apiError(result.status, result.error);
  return json(result, successStatus);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Thrown by the body helpers below; answered as 400 by `mobileRoute`. */
export class BadRequest extends Error {}

/** The JSON object body, or `{}` when there is none. Anything else is a 400. */
export async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequest("Body must be JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new BadRequest("Body must be a JSON object.");
  return parsed as Record<string, unknown>;
}

export function requireString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new BadRequest(`"${key}" must be a string.`);
  return value;
}

export function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new BadRequest(`"${key}" must be a string.`);
  return value;
}

export function requireBoolean(body: Record<string, unknown>, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") throw new BadRequest(`"${key}" must be true or false.`);
  return value;
}

export function requireNumber(body: Record<string, unknown>, key: string): number {
  const value = body[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new BadRequest(`"${key}" must be a number.`);
  return value;
}

export function requireUuid(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (!isUuid(value)) throw new BadRequest(`"${key}" must be an id.`);
  return value;
}

export function stringArray(body: Record<string, unknown>, key: string): string[] {
  const value = body[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new BadRequest(`"${key}" must be a list of strings.`);
  return value;
}

type Params = Record<string, string>;

/**
 * Wraps a mobile route handler: answers 401 without a valid bearer token,
 * 404 when an `[id]` segment isn't a UUID, 400 for a malformed body, and 500
 * (logged) for anything unexpected.
 */
export function mobileRoute<P extends Params = Record<string, never>>(
  handler: (args: { request: NextRequest; ctx: ServiceContext; params: P }) => Promise<Response>,
) {
  return async (request: NextRequest, segment: { params: Promise<P> }): Promise<Response> => {
    try {
      const ctx = await authenticateMobile(request);
      if (!ctx) return unauthorized();
      // Routes without dynamic segments get no params (undefined), not an empty object.
      const params = ((await segment?.params) ?? {}) as P;
      if (Object.values(params).some((value) => !isUuid(value))) return apiError(404, "Not found.");
      return await handler({ request, ctx, params });
    } catch (error) {
      if (error instanceof BadRequest) return apiError(400, error.message);
      console.error("[mobile-api]", request.method, request.nextUrl.pathname, error instanceof Error ? error.message : error);
      return apiError(500, "Something went wrong.");
    }
  };
}
