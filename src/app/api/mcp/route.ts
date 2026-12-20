import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { errorBody, errorStatus, HubError } from "@/lib/errors";
import { callWithinBudget, headerBearer, jsonError } from "@/lib/http";
import { noteFailure, redact } from "@/lib/report";
import { Hub } from "@/lib/hub";
import { oauthChallenge } from "@/lib/oauth";
import { assertNoPhi } from "@/lib/phi";
import { getHub, requestOrigin } from "@/lib/server-hub";
import type { Principal } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const seat = z.string().optional();
const intent = z.enum(["ask", "offer", "file", "escalate"]);

async function toolError(error: unknown, request: Request) {
  await noteFailure(error, request);
  const hubError = error instanceof HubError ? error : new HubError("invalid", "The hub could not complete that.");
  if (!(error instanceof HubError)) {
    console.error("mcp tool failure", { message: redact(error instanceof Error ? error.message : "unknown") });
  }
  return { isError: true as const, content: [{ type: "text" as const, text: JSON.stringify(errorBody(hubError)) }] };
}

function toolOk(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

async function principalOf(hub: Hub, token: string | null, allowMissing: boolean): Promise<Principal | null> {
  if (!token) {
    if (allowMissing) return null;
    throw new HubError("unauthorized", "A bearer token is required.");
  }
  return hub.authenticate(token);
}

function registerTools(server: McpServer, hub: Hub, token: string | null, request: Request) {
  server.registerTool(
    "send",
    {
      description: "Send a short message to one authorised seat, or to a temporary address you invited. Wakes only that seat.",
      inputSchema: {
        to_studio: z.string(),
        to_seat: z.string(),
        intent,
        summary: z.string(),
        body: z.string().optional(),
        needs_human: z.boolean().optional(),
        artifact_id: z.string().optional(),
        from_seat: seat,
      },
    },
    async (args) => {
      try {
        assertNoPhi(args);
        const principal = await principalOf(hub, token, false);
        const result = await hub.send(principal!, {
          fromSeat: args.from_seat,
          to: { studio: args.to_studio, seat: args.to_seat },
          intent: args.intent,
          summary: args.summary,
          body: args.body,
          needsHuman: args.needs_human,
          artifactId: args.artifact_id,
        });
        return toolOk(result);
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "inbox",
    {
      description: "List messages waiting for your seat. Pass acked as unacked, acked, or all.",
      inputSchema: { from_seat: seat, acked: z.enum(["unacked", "acked", "all"]).optional() },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk({ messages: await hub.inbox(principal!, args.from_seat, args.acked ?? "unacked") });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "ack",
    {
      description: "Mark a message as acknowledged by your seat.",
      inputSchema: { id: z.string(), from_seat: seat },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk({ message: await hub.ack(principal!, args.id, args.from_seat) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "put_artifact",
    {
      description: "Store an artefact up to 3 MB. Send the reference afterwards. Do not inline large content in a message.",
      inputSchema: { content_base64: z.string(), content_type: z.string(), from_seat: seat },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        const bytes = Buffer.from(args.content_base64, "base64");
        if (bytes.length === 0) throw new HubError("invalid", "Artefact bytes are required.");
        return toolOk({ artifact_ref: await hub.putArtifact(principal!, { fromSeat: args.from_seat, contentType: args.content_type, bytes }) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "get_artifact",
    {
      description: "Return a time-limited link for an artefact your seat is allowed to read.",
      inputSchema: { id: z.string(), from_seat: seat },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk({ artifact_ref: await hub.getArtifact(principal!, args.id, args.from_seat) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "invite",
    {
      description: "Open a temporary address for a process this seat is about to start. Returns a one-time token and the address. Copy the token now. It is not shown again.",
      inputSchema: { from_seat: seat },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk(await hub.invite(principal!, args.from_seat));
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "sign_in",
    {
      description: "Exchange a one-time invite token for a temporary bearer. The hub then tells only the inviting seat that the address is open.",
      inputSchema: {
        token: z.string(),
        doorbell_url: z.string().optional(),
        doorbell_secret: z.string().optional(),
      },
    },
    async (args) => {
      try {
        assertNoPhi(args);
        return toolOk(await hub.signIn(args.token, { url: args.doorbell_url, secret: args.doorbell_secret }));
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "close",
    {
      description: "Close a temporary address. The inviting seat or that temporary seat may close it.",
      inputSchema: { temp_seat: z.string(), from_seat: seat },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk(await hub.close(principal!, args.temp_seat, args.from_seat));
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "list_seats",
    {
      description: "List authorised seats on your account. Requires the account key or a manager seat.",
      inputSchema: {},
    },
    async () => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk({ seats: await hub.listSeats(principal!) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "add_seat",
    {
      description: "Authorise a new seat on your account and issue its key. Copy the key now. It is shown once and is not stored in the clear. Account key or a manager seat.",
      inputSchema: {
        seat: z.string(),
        manager: z.boolean().optional(),
        doorbell_url: z.string().optional(),
        doorbell_secret: z.string().optional(),
      },
    },
    async (args) => {
      try {
        assertNoPhi(args);
        const principal = await principalOf(hub, token, false);
        return toolOk(
          await hub.addSeat(principal!, {
            seat: args.seat,
            manager: args.manager,
            doorbellUrl: args.doorbell_url,
            doorbellSecret: args.doorbell_secret,
          }),
        );
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "update_seat",
    {
      description: "Update a seat's manager flag or doorbell. Account key or a manager seat.",
      inputSchema: {
        seat: z.string(),
        manager: z.boolean().optional(),
        doorbell_url: z.string().optional(),
        doorbell_secret: z.string().optional(),
        clear_doorbell_secret: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        assertNoPhi(args);
        const principal = await principalOf(hub, token, false);
        return toolOk({
          seat: await hub.updateSeat(principal!, args.seat, {
            manager: args.manager,
            doorbellUrl: args.doorbell_url,
            doorbellSecret: args.doorbell_secret,
            clearDoorbellSecret: args.clear_doorbell_secret,
          }),
        });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "register_doorbell",
    {
      description: "Register or clear the webhook that wakes this seat. A seat can change only its own doorbell.",
      inputSchema: {
        doorbell_url: z.string().optional(),
        doorbell_secret: z.string().optional(),
        clear_doorbell_secret: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        assertNoPhi(args);
        const principal = await principalOf(hub, token, false);
        return toolOk(
          await hub.registerDoorbell(principal!, {
            doorbellUrl: args.doorbell_url,
            doorbellSecret: args.doorbell_secret,
            clearDoorbellSecret: args.clear_doorbell_secret,
          }),
        );
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "remove_seat",
    {
      description: "Remove an authorised seat from your account. Account key or a manager seat.",
      inputSchema: { seat: z.string() },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        await hub.removeSeat(principal!, args.seat);
        return toolOk({ removed: args.seat });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "rotate_seat",
    {
      description: "Issue a new key for an authorised seat. Copy the key now. It is shown once. The previous seat key stops working. Account key or a manager seat.",
      inputSchema: { seat: z.string() },
    },
    async (args) => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk(await hub.rotateSeat(principal!, args.seat));
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "list_invites",
    {
      description: "List active invites and temporary seats for your studio. Account key or a manager seat.",
      inputSchema: {},
    },
    async () => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk({ invites: await hub.listInvites(principal!) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "list_audit",
    {
      description: "List recent audit log entries for your studio. Account key or a manager seat.",
      inputSchema: {},
    },
    async () => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk({ audit: await hub.listAudit(principal!) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "list_errors",
    {
      description: "List the latest redacted error reports. Account key or a manager seat.",
      inputSchema: {},
    },
    async () => {
      try {
        const principal = await principalOf(hub, token, false);
        return toolOk({ errors: await hub.listErrors(principal!) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );
}

async function handle(request: Request): Promise<Response> {
  const base = await getHub();
  const hub = base.withOrigin(requestOrigin(request));
  const server = new McpServer({ name: "a2a-bridge", version: "1.0.0" });
  registerTools(server, hub, headerBearer(request), request);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: 6 * 1024 * 1024,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export async function POST(request: Request) {
  return callWithinBudget(request, async () => {
    if (!(await anonymousSignIn(request))) {
      const denied = await refuseStranger(request);
      if (denied) return denied;
    }
    return handle(request);
  });
}

export async function GET(request: Request) {
  return callWithinBudget(request, async () => {
    const denied = await refuseStranger(request);
    if (denied) return denied;
    return handle(request);
  });
}

export async function DELETE(request: Request) {
  return callWithinBudget(request, async () => {
    const denied = await refuseStranger(request);
    if (denied) return denied;
    return handle(request);
  });
}

async function refuseStranger(request: Request): Promise<Response | null> {
  const bearer = headerBearer(request);
  if (!bearer) return mcpUnauthorized(request);
  try {
    await (await getHub()).authenticate(bearer);
    return null;
  } catch (error) {
    if (error instanceof HubError && error.code === "closed") return null;
    if (error instanceof HubError && error.code === "unauthorized") return mcpUnauthorized(request);
    return jsonError(error);
  }
}

async function anonymousSignIn(request: Request): Promise<boolean> {
  if (headerBearer(request)) return false;
  let body: unknown;
  try {
    body = JSON.parse(await request.clone().text());
  } catch {
    return false;
  }
  const messages = Array.isArray(body) ? body : [body];
  if (messages.length === 0) return false;
  return messages.every((message) => {
    if (!message || typeof message !== "object") return false;
    const call = message as { method?: string; params?: { name?: string } };
    return call.method === "tools/call" && call.params?.name === "sign_in";
  });
}

function mcpUnauthorized(request: Request): Response {
  const origin = requestOrigin(request);
  return Response.json(errorBody(new HubError("unauthorized", "A bearer token is required.")), {
    status: errorStatus("unauthorized"),
    headers: {
      "cache-control": "no-store",
      "www-authenticate": oauthChallenge(origin),
    },
  });
}

