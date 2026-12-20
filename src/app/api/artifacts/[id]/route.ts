import { callWithinBudget, jsonError } from "@/lib/http";
import { safeContentType } from "@/lib/limits";
import { getHub } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return callWithinBudget(request, () => readArtifact(request, context));
}

async function readArtifact(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const { id } = await context.params;
    const url = new URL(request.url);
    const exp = Number(url.searchParams.get("exp"));
    const studio = url.searchParams.get("studio") ?? "";
    const sig = url.searchParams.get("sig") ?? "";
    if (!Number.isFinite(exp) || !studio || !sig) {
      return Response.json({ error: "That artefact link is not valid.", code: "forbidden" }, { status: 403 });
    }
    const hub = await getHub();
    const artifact = await hub.readSignedArtifact(id, studio, exp, sig);
    return new Response(new Uint8Array(artifact.bytes), {
      headers: {
        "content-type": safeContentType(artifact.contentType),
        "content-disposition": "attachment",
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  } catch (error) {
    return jsonError(error, request);
  }
}
