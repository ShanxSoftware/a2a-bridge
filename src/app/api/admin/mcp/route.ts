import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { errorBody, errorStatus, HubError } from "@/lib/errors";
import { callWithinBudget, headerBearer, jsonError } from "@/lib/http";
import { handleMcp, toolError, toolOk } from "@/lib/mcp-http";
import { assertNoPhi } from "@/lib/phi";
import { getHub } from "@/lib/server-hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function registerAdminTools(server: McpServer, token: string | null, request: Request) {
  server.registerTool(
    "list_studios",
    {
      description: "List studio records on this hub. Requires the hub admin key.",
      inputSchema: {},
    },
    async () => {
      try {
        const hub = await getHub();
        return toolOk({ studios: await hub.listStudios(token) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "create_studio",
    {
      description:
        "Create a studio and issue its account key. Copy the key now. It is shown once and is not stored in the clear. Requires the hub admin key.",
      inputSchema: { id: z.string(), label: z.string().optional() },
    },
    async (args) => {
      try {
        assertNoPhi(args);
        const hub = await getHub();
        return toolOk(await hub.createStudio(token, { id: args.id, label: args.label }));
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "update_studio",
    {
      description: "Update a studio label, or disable or enable the studio. Requires the hub admin key.",
      inputSchema: {
        studio: z.string(),
        label: z.string().optional(),
        disabled: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        assertNoPhi(args);
        const hub = await getHub();
        return toolOk({
          studio: await hub.updateStudio(token, args.studio, { label: args.label, disabled: args.disabled }),
        });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "rotate_studio_key",
    {
      description:
        "Issue a new account key for a studio. Copy the key now. It is shown once. The previous key keeps working until the next rotation. Requires the hub admin key.",
      inputSchema: { studio: z.string() },
    },
    async (args) => {
      try {
        const hub = await getHub();
        return toolOk(await hub.rotateStudioKey(token, args.studio));
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "list_errors",
    {
      description: "List the latest redacted error reports for the hub. Requires the hub admin key.",
      inputSchema: {},
    },
    async () => {
      try {
        const hub = await getHub();
        return toolOk({ errors: await hub.listErrorsForAdmin(token) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );

  server.registerTool(
    "list_audit",
    {
      description: "List recent audit log entries for the hub. Requires the hub admin key.",
      inputSchema: {},
    },
    async () => {
      try {
        const hub = await getHub();
        return toolOk({ audit: await hub.listAuditForAdmin(token) });
      } catch (error) {
        return toolError(error, request);
      }
    },
  );
}

async function handle(request: Request): Promise<Response> {
  const token = headerBearer(request);
  return handleMcp(request, "a2a-bridge-admin", (server) => registerAdminTools(server, token, request));
}

export async function POST(request: Request) {
  return callWithinBudget(request, async () => {
    const denied = await refuseAdminStranger(request);
    if (denied) return denied;
    return handle(request);
  });
}

export async function GET(request: Request) {
  return callWithinBudget(request, async () => {
    const denied = await refuseAdminStranger(request);
    if (denied) return denied;
    return handle(request);
  });
}

export async function DELETE(request: Request) {
  return callWithinBudget(request, async () => {
    const denied = await refuseAdminStranger(request);
    if (denied) return denied;
    return handle(request);
  });
}

async function refuseAdminStranger(request: Request): Promise<Response | null> {
  const bearer = headerBearer(request);
  if (!bearer) return adminUnauthorized();
  try {
    (await getHub()).assertAdmin(bearer);
    return null;
  } catch (error) {
    if (error instanceof HubError && error.code === "unauthorized") return adminUnauthorized();
    return jsonError(error);
  }
}

function adminUnauthorized(): Response {
  return Response.json(errorBody(new HubError("unauthorized", "The hub admin key is required.")), {
    status: errorStatus("unauthorized"),
    headers: { "cache-control": "no-store" },
  });
}
