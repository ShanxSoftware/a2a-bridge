import { NextResponse } from "next/server";
import { runWithRequest, withDeadline } from "./budget";
import { errorBody, errorStatus, HubError } from "./errors";
import { noteFailure, redact } from "./report";

export const SESSION_COOKIE = "a2a_session";
export const FLASH_COOKIE = "a2a_flash";
export const NOTICE_COOKIE = "a2a_notice";

export function headerBearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() || null;
}

export function cookieValue(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export async function jsonError(error: unknown, request?: Request): Promise<Response> {
  await noteFailure(error, request);
  if (error instanceof HubError) {
    return Response.json(errorBody(error), { status: errorStatus(error.code) });
  }
  const route = request ? safePath(request) : "internal";
  console.error("hub failure", { route, message: redact(error instanceof Error ? error.message : "unknown") });
  return Response.json({ error: "The hub could not complete that.", code: "invalid" }, { status: 500 });
}

export async function callWithinBudget(request: Request, work: () => Promise<Response>): Promise<Response> {
  try {
    return await runWithRequest(() => withDeadline(work()));
  } catch (error) {
    return jsonError(error, request);
  }
}

function safePath(request: Request): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return "internal";
  }
}

export function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  const type = request.headers.get("content-type") ?? "";
  return accept.includes("application/json") || type.includes("application/json");
}

export async function readFields(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json()) as Record<string, unknown>;
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(body ?? {})) {
      if (value === undefined || value === null) continue;
      fields[key] = typeof value === "boolean" ? (value ? "on" : "") : String(value);
    }
    return fields;
  }
  const form = await request.formData();
  const fields: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") fields[key] = value;
  }
  return fields;
}

function cookieSuffix(maxAge: number): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieSuffix(43200)}`;
}

export function flashCookie(seat: string, token: string): string {
  const value = encodeURIComponent(JSON.stringify({ seat, token }));
  return `${FLASH_COOKIE}=${value}; ${cookieSuffix(120)}`;
}

export function clearCookie(name: string): string {
  return `${name}=; ${cookieSuffix(0)}`;
}

export function publicErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof HubError) return error.message;
  if (error instanceof Error) {
    const text = error.message.replace(/\s+/g, " ").trim();
    if (text && !containsCredential(text)) return text.slice(0, 300);
  }
  return fallback;
}

function containsCredential(text: string): boolean {
  return /bearer\s+\S|vercel_blob_|BEGIN |eyJ[A-Za-z0-9_-]{20,}/i.test(text);
}

function noticeCookie(message: string): string {
  return `${NOTICE_COOKIE}=${encodeURIComponent(message.slice(0, 300))}; ${cookieSuffix(120)}`;
}

export async function refusedSeatChange(request: Request, error: unknown): Promise<NextResponse> {
  if (error instanceof HubError && error.code === "timeout") throw error;
  const message = publicErrorMessage(error, "The seat could not be saved.");
  await noteFailure(error, request);
  console.error("seat change failed", {
    session: Boolean(cookieValue(request, SESSION_COOKIE)),
    code: error instanceof HubError ? error.code : "store",
    message: redact(message),
  });
  const response = NextResponse.redirect(new URL("/?error=seat", request.url), 303);
  response.headers.append("set-cookie", noticeCookie(message));
  return response;
}
