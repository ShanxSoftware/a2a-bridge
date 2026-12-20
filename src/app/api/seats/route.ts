import { assertNoPhi } from "@/lib/phi";
import { callWithinBudget, cookieValue, flashCookie, headerBearer, jsonError, readFields, refusedSeatChange, SESSION_COOKIE, wantsJson } from "@/lib/http";
import { getHub } from "@/lib/server-hub";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function principal(request: Request) {
  const hub = await getHub();
  const token = headerBearer(request) ?? cookieValue(request, SESSION_COOKIE);
  return { hub, principal: await hub.authenticate(token) };
}

export async function GET(request: Request) {
  return callWithinBudget(request, () => list(request));
}

async function list(request: Request): Promise<Response> {
  try {
    const auth = await principal(request);
    return Response.json({ seats: await auth.hub.listSeats(auth.principal) });
  } catch (error) {
    return jsonError(error, request);
  }
}

export async function POST(request: Request) {
  return callWithinBudget(request, () => add(request));
}

async function add(request: Request): Promise<Response> {
  try {
    const fields = await readFields(request);
    assertNoPhi(fields);
    const auth = await principal(request);
    const created = await auth.hub.addSeat(auth.principal, {
      seat: (fields.seat ?? "").trim().toLowerCase(),
      manager: fields.manager === "on" || fields.manager === "true",
      doorbellUrl: fields.doorbell_url,
      doorbellSecret: fields.doorbell_secret,
    });
    if (wantsJson(request)) return Response.json(created, { status: 201 });
    const response = NextResponse.redirect(new URL(`/?added=${encodeURIComponent(created.seat.seat)}`, request.url), 303);
    response.headers.append(
      "set-cookie",
      flashCookie(created.seat.seat, created.token),
    );
    return response;
  } catch (error) {
    if (!wantsJson(request)) return refusedSeatChange(request, error);
    return jsonError(error, request);
  }
}
