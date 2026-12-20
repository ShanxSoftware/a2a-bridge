import { HubError } from "@/lib/errors";
import { callWithinBudget, clearCookie, readFields, SESSION_COOKIE, sessionCookie, wantsJson } from "@/lib/http";
import { noteFailure } from "@/lib/report";
import { getHub } from "@/lib/server-hub";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  return callWithinBudget(request, () => signIn(request));
}

async function signIn(request: Request): Promise<Response> {
  const fields = await readFields(request);
  const token = fields.token?.trim();
  const json = wantsJson(request);
  try {
    if (!token) throw new HubError("unauthorized", "A key is required.");
    const hub = await getHub();
    if (hub.isAdminToken(token)) {
      if (json) {
        const response = NextResponse.json({ studio: null, kind: "admin", seat: null, manager: true });
        response.headers.append("set-cookie", sessionCookie(token));
        return response;
      }
      const response = NextResponse.redirect(new URL("/", request.url), 303);
      response.headers.append("set-cookie", sessionCookie(token));
      return response;
    }
    const principal = await hub.authenticate(token);
    if (json) {
      const response = NextResponse.json({
        studio: principal.kind === "temp" ? "temp" : principal.studio,
        kind: principal.kind,
        seat: principal.kind === "account" ? null : principal.seat,
        manager: principal.kind === "seat" ? principal.manager : principal.kind === "account",
      });
      response.headers.append("set-cookie", sessionCookie(token));
      return response;
    }
    const response = NextResponse.redirect(new URL("/", request.url), 303);
    response.headers.append("set-cookie", sessionCookie(token));
    return response;
  } catch (error) {
    if (error instanceof HubError && error.code === "timeout") throw error;
    await noteFailure(error, request);
    if (json) {
      const message = error instanceof HubError ? error.message : "That key was not recognised.";
      const code = error instanceof HubError ? error.code : "unauthorized";
      return NextResponse.json({ error: message, code }, { status: 401 });
    }
    return NextResponse.redirect(new URL("/?error=unauthorised", request.url), 303);
  }
}

export function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.headers.append("set-cookie", clearCookie(SESSION_COOKIE));
  return response;
}
