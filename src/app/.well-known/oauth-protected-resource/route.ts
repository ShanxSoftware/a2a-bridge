import { protectedResourceMetadata } from "@/lib/oauth";
import { requestOrigin } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function GET(request: Request) {
  return Response.json(protectedResourceMetadata(requestOrigin(request)), {
    headers: { "cache-control": "no-store" },
  });
}
