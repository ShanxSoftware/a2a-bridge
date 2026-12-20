import { callWithinBudget, clearCookie, SESSION_COOKIE, wantsJson } from "@/lib/http";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function POST(request: Request) {
  return callWithinBudget(request, async () => logout(request));
}

function logout(request: Request): Response {
  if (wantsJson(request)) {
    const response = NextResponse.json({ ok: true });
    response.headers.append("set-cookie", clearCookie(SESSION_COOKIE));
    return response;
  }
  const response = NextResponse.redirect(new URL("/", request.url), 303);
  response.headers.append("set-cookie", clearCookie(SESSION_COOKIE));
  return response;
}
