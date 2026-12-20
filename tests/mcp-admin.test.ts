import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { hashKey } from "../src/lib/ids.ts";
import { LocalKv } from "../src/lib/kv.ts";
import { resetHubCache } from "../src/lib/server-hub.ts";
import { Store } from "../src/lib/store.ts";
import { seedStudio } from "./helpers.ts";

let rpcId = 1;

async function mcp(handler: (request: Request) => Promise<Response>, url: string, token: string | null, method: string, params: unknown) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await handler(
    new Request(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
    }),
  );
  const text = await response.text();
  let body: {
    result?: { isError?: boolean; content?: { text?: string }[]; tools?: { name: string }[] };
    error?: { message?: string };
  } = {};
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    body = {};
  }
  return { status: response.status, body, text };
}

function toolValue(result: { body: { result?: { isError?: boolean; content?: { text?: string }[] } } }) {
  const raw = result.body.result?.content?.[0]?.text;
  assert.equal(Boolean(raw), true);
  const parsed = JSON.parse(raw ?? "{}") as { error?: string; code?: string };
  if (result.body.result?.isError) {
    const error = new Error(parsed.error ?? "tool error") as Error & { code?: string };
    error.code = parsed.code;
    throw error;
  }
  return parsed;
}

test("studio MCP management tools and admin MCP gating", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-mcp-"));
  const previous = {
    data: process.env.A2A_BRIDGE_DATA_DIR,
    secret: process.env.A2A_BRIDGE_SIGNING_SECRET,
    admin: process.env.A2A_BRIDGE_ADMIN_KEY,
    blob: process.env.BLOB_READ_WRITE_TOKEN,
    loop: process.env.A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL,
  };
  process.env.A2A_BRIDGE_DATA_DIR = dir;
  process.env.A2A_BRIDGE_SIGNING_SECRET = "test-signing-secret";
  process.env.A2A_BRIDGE_ADMIN_KEY = "admin-account-key";
  process.env.BLOB_READ_WRITE_TOKEN = "";
  process.env.A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL = "1";
  resetHubCache();
  try {
    const store = new Store(new LocalKv(dir));
    await seedStudio(store, "alpha", "alpha-account-key");
    const mcpRoute = await import("../src/app/api/mcp/route.ts");
    const adminRoute = await import("../src/app/api/admin/mcp/route.ts");

    const listed = await mcp(mcpRoute.POST, "http://hub.test/api/mcp", "alpha-account-key", "tools/list", {});
    const names = (listed.body.result?.tools ?? []).map((tool) => tool.name);
    for (const name of ["rotate_seat", "list_invites", "list_audit", "list_errors", "add_seat"]) {
      assert.equal(names.includes(name), true);
    }

    const createdSeat = toolValue(
      await mcp(mcpRoute.POST, "http://hub.test/api/mcp", "alpha-account-key", "tools/call", {
        name: "add_seat",
        arguments: { seat: "editor", manager: true },
      }),
    ) as { token: string };
    const clerk = toolValue(
      await mcp(mcpRoute.POST, "http://hub.test/api/mcp", "alpha-account-key", "tools/call", {
        name: "add_seat",
        arguments: { seat: "clerk" },
      }),
    ) as { token: string };
    const rotated = toolValue(
      await mcp(mcpRoute.POST, "http://hub.test/api/mcp", "alpha-account-key", "tools/call", {
        name: "rotate_seat",
        arguments: { seat: "editor" },
      }),
    ) as { token: string };
    assert.equal(rotated.token === createdSeat.token, false);
    const storedSeat = await store.getSeat("alpha", "editor");
    assert.equal(storedSeat?.keyHash, hashKey(rotated.token));

    await mcp(mcpRoute.POST, "http://hub.test/api/mcp", rotated.token, "tools/call", {
      name: "invite",
      arguments: {},
    });
    const invites = toolValue(
      await mcp(mcpRoute.POST, "http://hub.test/api/mcp", "alpha-account-key", "tools/call", {
        name: "list_invites",
        arguments: {},
      }),
    ) as { invites: { status: string }[] };
    assert.equal(invites.invites.length >= 1, true);

    const audit = toolValue(
      await mcp(mcpRoute.POST, "http://hub.test/api/mcp", "alpha-account-key", "tools/call", {
        name: "list_audit",
        arguments: {},
      }),
    ) as { audit: unknown[] };
    assert.equal(audit.audit.length >= 1, true);

    const errors = toolValue(
      await mcp(mcpRoute.POST, "http://hub.test/api/mcp", "alpha-account-key", "tools/call", {
        name: "list_errors",
        arguments: {},
      }),
    ) as { errors: unknown[] };
    assert.equal(Array.isArray(errors.errors), true);

    try {
      toolValue(
        await mcp(mcpRoute.POST, "http://hub.test/api/mcp", clerk.token, "tools/call", {
          name: "list_invites",
          arguments: {},
        }),
      );
      assert.fail("manager flag is required");
    } catch (error) {
      assert.equal((error as { code?: string }).code, "forbidden");
    }

    const adminDenied = await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "alpha-account-key", "tools/list", {});
    assert.equal(adminDenied.status, 401);
    const adminMissing = await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", null, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    assert.equal(adminMissing.status, 401);

    const adminTools = await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "admin-account-key", "tools/list", {});
    const adminNames = (adminTools.body.result?.tools ?? []).map((tool) => tool.name);
    for (const name of ["list_studios", "create_studio", "update_studio", "rotate_studio_key", "list_errors", "list_audit"]) {
      assert.equal(adminNames.includes(name), true);
    }

    const createdStudio = toolValue(
      await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "admin-account-key", "tools/call", {
        name: "create_studio",
        arguments: { id: "beta", label: "Beta" },
      }),
    ) as { token: string; studio: { id: string } };
    assert.equal(createdStudio.studio.id, "beta");
    const studios = toolValue(
      await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "admin-account-key", "tools/call", {
        name: "list_studios",
        arguments: {},
      }),
    ) as { studios: { id: string }[] };
    assert.equal(studios.studios.some((studio) => studio.id === "beta"), true);

    toolValue(
      await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "admin-account-key", "tools/call", {
        name: "update_studio",
        arguments: { studio: "beta", disabled: true },
      }),
    );
    const disabled = await store.getStudio("beta");
    assert.equal(disabled?.disabled, true);

    const rotatedStudio = toolValue(
      await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "admin-account-key", "tools/call", {
        name: "rotate_studio_key",
        arguments: { studio: "alpha" },
      }),
    ) as { token: string };
    assert.equal(rotatedStudio.token.length > 20, true);

    const adminAudit = toolValue(
      await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "admin-account-key", "tools/call", {
        name: "list_audit",
        arguments: {},
      }),
    ) as { audit: unknown[] };
    assert.equal(adminAudit.audit.length >= 1, true);
    const adminErrors = toolValue(
      await mcp(adminRoute.POST, "http://hub.test/api/admin/mcp", "admin-account-key", "tools/call", {
        name: "list_errors",
        arguments: {},
      }),
    ) as { errors: unknown[] };
    assert.equal(Array.isArray(adminErrors.errors), true);
  } finally {
    resetHubCache();
    process.env.A2A_BRIDGE_DATA_DIR = previous.data;
    process.env.A2A_BRIDGE_SIGNING_SECRET = previous.secret;
    process.env.A2A_BRIDGE_ADMIN_KEY = previous.admin;
    process.env.BLOB_READ_WRITE_TOKEN = previous.blob;
    process.env.A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL = previous.loop;
    await rm(dir, { recursive: true, force: true });
  }
});
