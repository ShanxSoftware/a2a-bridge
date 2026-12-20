import { HubError } from "@/lib/errors";
import { callWithinBudget } from "@/lib/http";
import { OAuthGrantError } from "@/lib/oauth";
import { noteFailure } from "@/lib/report";
import { getHub } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  return callWithinBudget(request, () => exchange(request));
}

async function exchange(request: Request): Promise<Response> {
  const fields = await readToken(request);
  if (fields.grant_type !== "authorization_code") {
    return Response.json({ error: "unsupported_grant_type" }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  try {
    const accessToken = await (await getHub()).exchangeSeatLogin({
      code: fields.code,
      clientId: fields.client_id,
      redirectUri: fields.redirect_uri,
      verifier: fields.code_verifier,
    });
    return Response.json(
      { access_token: accessToken, token_type: "Bearer" },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof HubError && error.code === "timeout") throw error;
    if (!(error instanceof OAuthGrantError)) await noteFailure(error, request);
    const oauthError = error instanceof OAuthGrantError ? error.oauthError : "invalid_grant";
    return Response.json({ error: oauthError }, { status: 400, headers: { "cache-control": "no-store" } });
  }
}

async function readToken(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json()) as Record<string, unknown>;
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(body ?? {})) {
      if (typeof value === "string") fields[key] = value;
    }
    return fields;
  }
  const form = new URLSearchParams(await request.text());
  return Object.fromEntries(form.entries());
}
