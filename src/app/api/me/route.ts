import { callWithinBudget, cookieValue, headerBearer, jsonError, SESSION_COOKIE } from "@/lib/http";
import { getHub } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  return callWithinBudget(request, () => readMe(request));
}

async function readMe(request: Request): Promise<Response> {
  try {
    const token = headerBearer(request) ?? cookieValue(request, SESSION_COOKIE);
    const hub = await getHub();
    if (hub.isAdminToken(token)) {
      return Response.json({ studio: null, kind: "admin", seat: null, manager: true });
    }
    const principal = await hub.authenticate(token);
    return Response.json({
      studio: principal.kind === "temp" ? "temp" : principal.studio,
      kind: principal.kind,
      seat: principal.kind === "account" ? null : principal.seat,
      manager: principal.kind === "seat" ? principal.manager : principal.kind === "account",
    });
  } catch (error) {
    return jsonError(error, request);
  }
}
