import { callWithinBudget, jsonError } from "@/lib/http";
import { getHub } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  return callWithinBudget(request, () => register(request));
}

async function register(request: Request): Promise<Response> {
  try {
    const body = (await request.json()) as { redirect_uris?: unknown };
    const created = await (await getHub()).registerOAuthClient(body?.redirect_uris);
    return Response.json(created, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return jsonError(error, request);
  }
}
