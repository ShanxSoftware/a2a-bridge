import { NextResponse } from "next/server";
import { HubError } from "@/lib/errors";
import { callWithinBudget } from "@/lib/http";
import { seatLoginPage } from "@/lib/oauth";
import { noteFailure } from "@/lib/report";
import { getHub } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface LoginFields {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

function fieldsFrom(source: URLSearchParams): LoginFields {
  return {
    clientId: source.get("client_id") ?? "",
    redirectUri: source.get("redirect_uri") ?? "",
    state: source.get("state") ?? "",
    codeChallenge: source.get("code_challenge") ?? "",
    codeChallengeMethod: source.get("code_challenge_method") ?? "",
  };
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function GET(request: Request) {
  return callWithinBudget(request, () => showLogin(request));
}

async function showLogin(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const fields = fieldsFrom(query);
  if ((query.get("response_type") ?? "code") !== "code") return html("<p>This sign-in link is not valid.</p>", 400);
  const allowed = await (await getHub()).oauthClientAllows(fields.clientId, fields.redirectUri);
  if (!allowed || !fields.state || fields.codeChallengeMethod !== "S256" || !fields.codeChallenge) {
    return html("<p>This sign-in link is not valid.</p>", 400);
  }
  return html(seatLoginPage(fields));
}

export async function POST(request: Request) {
  return callWithinBudget(request, () => submitLogin(request));
}

async function submitLogin(request: Request): Promise<Response> {
  const form = new URLSearchParams(await request.text());
  const fields = fieldsFrom(form);
  try {
    const location = await (await getHub()).beginSeatLogin({
      ...fields,
      seatKey: form.get("seat_key") ?? "",
    });
    return NextResponse.redirect(location, 302);
  } catch (error) {
    if (error instanceof HubError && error.code === "timeout") throw error;
    await noteFailure(error, request);
    if (error instanceof HubError && error.message === "This sign-in link is not valid.") {
      return html("<p>This sign-in link is not valid.</p>", 400);
    }
    const message = error instanceof HubError ? error.message : "That seat key was not recognised.";
    return html(seatLoginPage(fields, message), 400);
  }
}
