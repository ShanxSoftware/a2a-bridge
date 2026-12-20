import { HubError } from "@/lib/errors";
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
import { noteFailure } from "@/lib/report";
import { getHub } from "@/lib/server-hub";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function adminToken(request: Request): string | null {
  return headerBearer(request) ?? cookieValue(request, SESSION_COOKIE);
}

export async function GET(request: Request, context: { params: Promise<{ studio: string }> }) {
  return callWithinBudget(request, () => readStudio(request, context));
}

async function readStudio(request: Request, context: { params: Promise<{ studio: string }> }): Promise<Response> {
  try {
    const { studio } = await context.params;
    const hub = await getHub();
    const studios = await hub.listStudios(adminToken(request));
    const found = studios.find((row) => row.id === studio);
    if (!found) throw new HubError("not_found", "That studio is not stored.");
    return Response.json({ studio: found });
  } catch (error) {
    return jsonError(error, request);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ studio: string }> }) {
  return callWithinBudget(request, () => patchStudio(request, context));
}

async function patchStudio(request: Request, context: { params: Promise<{ studio: string }> }): Promise<Response> {
  try {
    const { studio } = await context.params;
    const fields = await readFields(request);
    const hub = await getHub();
    const updated = await hub.updateStudio(adminToken(request), studio, {
      label: fields.label,
      disabled: fields.disabled === undefined ? undefined : fields.disabled === "on" || fields.disabled === "true",
    });
    return Response.json({ studio: updated });
  } catch (error) {
    return jsonError(error, request);
  }
}

export async function POST(request: Request, context: { params: Promise<{ studio: string }> }) {
  return callWithinBudget(request, () => postStudio(request, context));
}

async function postStudio(request: Request, context: { params: Promise<{ studio: string }> }): Promise<Response> {
  try {
    const { studio } = await context.params;
    const fields = await readFields(request);
    const hub = await getHub();
    const token = adminToken(request);
    if (fields._action === "rotate") {
      const rotated = await hub.rotateStudioKey(token, studio);
      if (wantsJson(request)) return Response.json(rotated);
      const response = NextResponse.redirect(new URL(`/?added=${encodeURIComponent(studio)}`, request.url), 303);
      response.headers.append("set-cookie", flashCookie(studio, rotated.token));
      return response;
    }
    const disabled = fields._action === "disable" ? true : fields._action === "enable" ? false : undefined;
    const updated = await hub.updateStudio(token, studio, {
      label: fields.label,
      disabled: disabled ?? (fields.disabled === undefined ? undefined : fields.disabled === "on" || fields.disabled === "true"),
    });
    if (wantsJson(request)) return Response.json({ studio: updated });
    return NextResponse.redirect(new URL("/", request.url), 303);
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
