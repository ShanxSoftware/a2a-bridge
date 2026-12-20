import { agentCard } from "@/lib/card";
import { requestOrigin } from "@/lib/server-hub";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function GET(request: Request) {
  return Response.json(agentCard(requestOrigin(request)), {
    headers: { "cache-control": "no-store" },
  });
}
