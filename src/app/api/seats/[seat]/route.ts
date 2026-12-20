import { callWithinBudget, cookieValue, flashCookie, headerBearer, jsonError, readFields, refusedSeatChange, SESSION_COOKIE, wantsJson } from "@/lib/http";
import { assertNoPhi } from "@/lib/phi";
import { getHub } from "@/lib/server-hub";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function auth(request: Request) {
  const hub = await getHub();
  const token = headerBearer(request) ?? cookieValue(request, SESSION_COOKIE);
  return { hub, principal: await hub.authenticate(token) };
}

export async function PATCH(request: Request, context: { params: Promise<{ seat: string }> }) {
  return callWithinBudget(request, () => patchSeat(request, context));
}

async function patchSeat(request: Request, context: { params: Promise<{ seat: string }> }): Promise<Response> {
  try {
    const { seat } = await context.params;
    const fields = await readFields(request);
    assertNoPhi(fields);
    const current = await auth(request);
    const updated = await current.hub.updateSeat(current.principal, seat, {
      manager: fields.manager === undefined ? undefined : fields.manager === "on" || fields.manager === "true",
      doorbellUrl: fields.doorbell_url,
      doorbellSecret: fields.doorbell_secret || undefined,
      clearDoorbellSecret: fields.clear_doorbell_secret === "on" || fields.clear_doorbell_secret === "true",
    });
    return Response.json({ seat: updated });
  } catch (error) {
    return jsonError(error, request);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ seat: string }> }) {
  return callWithinBudget(request, () => deleteSeat(request, context));
}

async function deleteSeat(request: Request, context: { params: Promise<{ seat: string }> }): Promise<Response> {
  try {
    const { seat } = await context.params;
    const current = await auth(request);
    await current.hub.removeSeat(current.principal, seat);
    if (wantsJson(request)) return Response.json({ removed: seat });
    return NextResponse.redirect(new URL("/", request.url), 303);
  } catch (error) {
    return jsonError(error, request);
  }
}

export async function POST(request: Request, context: { params: Promise<{ seat: string }> }) {
  return callWithinBudget(request, () => postSeat(request, context));
}

async function postSeat(request: Request, context: { params: Promise<{ seat: string }> }): Promise<Response> {
  try {
    const { seat } = await context.params;
    const fields = await readFields(request);
    const current = await auth(request);
    if (fields._action === "remove") {
      await current.hub.removeSeat(current.principal, seat);
      if (wantsJson(request)) return Response.json({ removed: seat });
      return NextResponse.redirect(new URL("/", request.url), 303);
    }
    if (fields._action === "rotate") {
      const rotated = await current.hub.rotateSeat(current.principal, seat);
      if (wantsJson(request)) return Response.json(rotated);
      const response = NextResponse.redirect(new URL(`/?added=${encodeURIComponent(seat)}`, request.url), 303);
      response.headers.append(
        "set-cookie",
        flashCookie(seat, rotated.token),
      );
      return response;
    }
    const updated = await current.hub.updateSeat(current.principal, seat, {
      manager: fields.manager === "on" || fields.manager === "true",
      doorbellUrl: fields.doorbell_url,
      doorbellSecret: fields.doorbell_secret || undefined,
      clearDoorbellSecret: fields.clear_doorbell_secret === "on",
    });
    if (wantsJson(request)) return Response.json({ seat: updated });
    return NextResponse.redirect(new URL("/", request.url), 303);
  } catch (error) {
    if (!wantsJson(request)) return refusedSeatChange(request, error);
    return jsonError(error, request);
  }
}
