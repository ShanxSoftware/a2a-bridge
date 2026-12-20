import { handleA2A } from "@/lib/a2a";
import { HubError } from "@/lib/errors";
import { callWithinBudget, headerBearer, jsonError } from "@/lib/http";
import { getHub, requestOrigin } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  return callWithinBudget(request, () => postA2A(request));
}

async function postA2A(request: Request): Promise<Response> {
  try {
    const base = await getHub();
    const hub = base.withOrigin(requestOrigin(request));
    const token = headerBearer(request);
    if (!token) throw new HubError("unauthorized", "A bearer token is required.");
    const principal = await hub.authenticate(token);
    const body = await request.json();
    const result = await handleA2A(hub, principal, body);
    const status = "error" in result && result.error && typeof result.error === "object" && result.error !== null && "data" in result.error
      ? statusFor((result.error as { data?: { code?: string } }).data?.code)
      : 200;
    return Response.json(result, { status });
  } catch (error) {
    return jsonError(error, request);
  }
}

function statusFor(code: string | undefined): number {
  if (code === "unauthorized") return 401;
  if (code === "forbidden" || code === "kill_switch") return 403;
  if (code === "not_found") return 404;
  if (code === "too_large") return 413;
  if (code === "closed") return 409;
  if (code === "timeout") return 504;
  if (code) return 400;
  return 200;
}
