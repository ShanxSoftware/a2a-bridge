import { assertNoPhi } from "@/lib/phi";
import {
  callWithinBudget,
  cookieValue,
  flashCookie,
  headerBearer,
  jsonError,
  publicErrorMessage,
  readFields,
  SESSION_COOKIE,
  wantsJson,
} from "@/lib/http";
import { HubError } from "@/lib/errors";
import { noteFailure } from "@/lib/report";
import { getHub } from "@/lib/server-hub";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function adminToken(request: Request): string | null {
  return headerBearer(request) ?? cookieValue(request, SESSION_COOKIE);
}

export async function GET(request: Request) {
  return callWithinBudget(request, () => list(request));
}

async function list(request: Request): Promise<Response> {
  try {
    const hub = await getHub();
    return Response.json({ studios: await hub.listStudios(adminToken(request)) });
  } catch (error) {
    return jsonError(error, request);
  }
}

export async function POST(request: Request) {
  return callWithinBudget(request, () => create(request));
}

async function create(request: Request): Promise<Response> {
  try {
    const fields = await readFields(request);
    assertNoPhi(fields);
    const hub = await getHub();
    const created = await hub.createStudio(adminToken(request), {
      id: (fields.id ?? fields.studio ?? "").trim().toLowerCase(),
      label: fields.label,
    });
    if (wantsJson(request)) return Response.json(created, { status: 201 });
    const response = NextResponse.redirect(new URL(`/?added=${encodeURIComponent(created.studio.id)}`, request.url), 303);
    response.headers.append("set-cookie", flashCookie(created.studio.id, created.token));
    return response;
  } catch (error) {
    if (!wantsJson(request)) return refusedAdminChange(request, error);
    return jsonError(error, request);
  }
}

async function refusedAdminChange(request: Request, error: unknown): Promise<NextResponse> {
  if (error instanceof HubError && error.code === "timeout") throw error;
  const message = publicErrorMessage(error, "The studio could not be saved.");
  await noteFailure(error, request);
  const response = NextResponse.redirect(new URL("/?error=studio", request.url), 303);
  response.headers.append(
    "set-cookie",
    `a2a_notice=${encodeURIComponent(message.slice(0, 300))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=120${process.env.NODE_ENV === "production" ? "; Secure" : ""}`,
  );
  return response;
}
