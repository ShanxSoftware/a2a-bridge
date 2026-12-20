import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { ARTIFACT_MAX_BYTES, BODY_MAX_BYTES } from "../src/lib/limits.ts";
import { pkceS256 } from "../src/lib/oauth.ts";

const ADMIN = "admin-smoke-account-key-0001";

async function catcher() {
  const hits: { to?: { seat?: string }; summary?: string }[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      hits.push(raw ? JSON.parse(raw) : {});
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}/`, hits, close: () => server.close() };
}

function startHub(env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(env.PORT), "-H", "127.0.0.1"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout?.on("data", (chunk) => {
    log += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    log += chunk.toString();
  });
  return { child, log: () => log };
}

async function waitFor(url: string, child: ChildProcess) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    if (child.exitCode !== null) throw new Error(`Hub exited early (${child.exitCode}).`);
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Hub did not start.");
}

function stop(child: ChildProcess) {
  if (process.platform === "win32" && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
  } else {
    child.kill();
  }
  return new Promise<void>((resolve) => {
    if (child.exitCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
}

let rpcId = 1;

async function mcp(base: string, token: string | null, method: string, params: unknown, route = "/api/mcp") {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${base}${route}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
  });
  const text = await response.text();
  const body = JSON.parse(text) as {
    result?: { isError?: boolean; content?: { text?: string }[]; tools?: { name: string }[] };
    error?: { message?: string };
  };
  if (body.error) throw new Error(body.error.message ?? "MCP error");
  const raw = body.result?.content?.[0]?.text;
  if (!raw) return body.result ?? {};
  const parsed = JSON.parse(raw) as { error?: string; code?: string };
  if (body.result?.isError) {
    const error = new Error(parsed.error ?? "tool error") as Error & { code?: string };
    error.code = parsed.code;
    throw error;
  }
  return parsed;
}

async function main() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "a2a-smoke-"));
  const editorWake = await catcher();
  const clerkWake = await catcher();
  const leadWake = await catcher();
  const buildWake = await catcher();
  const port = 4173;
  const base = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    A2A_BRIDGE_ADMIN_KEY: ADMIN,
    A2A_BRIDGE_SIGNING_SECRET: "smoke-signing-secret",
    A2A_BRIDGE_DATA_DIR: dataDir,
    A2A_BRIDGE_KILL_SWITCH: "0",
    A2A_BRIDGE_INVITE_TTL_HOURS: "0.001",
    A2A_BRIDGE_TEMP_IDLE_DAYS: "0.00005",
    A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL: "1",
    BLOB_READ_WRITE_TOKEN: "",
  };
  let hub = startHub(env);
  const failures: string[] = [];
  const check = (name: string, ok: boolean) => {
    if (!ok) failures.push(name);
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
  };

  try {
    await waitFor(`${base}/`, hub.child);
    const home = await fetch(`${base}/`);
    const homeHtml = await home.text();
    check("login page", homeHtml.includes("Sign in") && homeHtml.includes("account key"));

    const cardResponse = await fetch(`${base}/.well-known/agent-card.json`);
    const cardText = await cardResponse.text();
    check("agent card", cardResponse.ok && !cardText.includes(ADMIN) && !cardText.includes("editor.test") && !cardText.includes("doorbell"));

    const init = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId++,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "smoke", version: "1.0.0" } },
      }),
    });
    const challengeHeader = init.headers.get("www-authenticate") ?? "";
    check("mcp initialize without a bearer", init.status === 401 && challengeHeader.includes("oauth-protected-resource"));
    const openGet = await fetch(`${base}/api/mcp`, { method: "GET", headers: { accept: "application/json, text/event-stream" } });
    const openDelete = await fetch(`${base}/api/mcp`, { method: "DELETE" });
    check("mcp get and delete without a bearer", openGet.status === 401 && openDelete.status === 401);

    const adminDenied = await fetch(`${base}/api/admin/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId++,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "smoke", version: "1.0.0" } },
      }),
    });
    check("admin mcp without a bearer", adminDenied.status === 401);

    const alphaCreated = (await mcp(base, ADMIN, "tools/call", {
      name: "create_studio",
      arguments: { id: "alpha", label: "Alpha" },
    }, "/api/admin/mcp")) as { token: string };
    const betaCreated = (await mcp(base, ADMIN, "tools/call", {
      name: "create_studio",
      arguments: { id: "beta", label: "Beta" },
    }, "/api/admin/mcp")) as { token: string };
    const ALPHA = alphaCreated.token;
    const BETA = betaCreated.token;

    const authed = await fetch(`${base}/api/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ALPHA}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId++,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "smoke", version: "1.0.0" } },
      }),
    });
    check("mcp initialize", authed.ok);

    const listed = (await mcp(base, ALPHA, "tools/list", {})) as { tools?: { name: string }[] };
    const names = (listed.tools ?? []).map((tool) => tool.name).join(" ");
    check(
      "mcp tools listed",
      ["send", "inbox", "ack", "put_artifact", "get_artifact", "invite", "sign_in", "close", "add_seat", "register_doorbell", "rotate_seat", "list_invites", "list_audit", "list_errors"].every((name) =>
        names.includes(name),
      ),
    );

    const editor = (await mcp(base, ALPHA, "tools/call", {
      name: "add_seat",
      arguments: { seat: "editor", manager: true, doorbell_url: editorWake.url },
    })) as { token: string };
    const clerk = (await mcp(base, ALPHA, "tools/call", {
      name: "add_seat",
      arguments: { seat: "clerk", manager: false, doorbell_url: clerkWake.url },
    })) as { token: string };
    const lead = (await mcp(base, BETA, "tools/call", {
      name: "add_seat",
      arguments: { seat: "lead", manager: true, doorbell_url: leadWake.url },
    })) as { token: string };

    try {
      await mcp(base, clerk.token, "tools/call", { name: "add_seat", arguments: { seat: "extra" } });
      check("clerk cannot add seats", false);
    } catch (error) {
      check("clerk cannot add seats", (error as { code?: string }).code === "forbidden");
    }

    const session = await fetch(`${base}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: ALPHA }),
      redirect: "manual",
    });
    const cookie = session.headers.get("set-cookie") ?? "";
    check("account sign-in cookie", session.status === 303 && cookie.includes("a2a_session"));
    const panel = await fetch(`${base}/`, { headers: { cookie: cookie.split(";")[0] ?? "" } });
    const panelHtml = await panel.text();
    check("panel lists management", panelHtml.includes("Add a seat") && panelHtml.includes("editor"));

    const adminSession = await fetch(`${base}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: ADMIN }),
      redirect: "manual",
    });
    const adminCookie = adminSession.headers.get("set-cookie") ?? "";
    const adminPanel = await fetch(`${base}/`, { headers: { cookie: adminCookie.split(";")[0] ?? "" } });
    const adminHtml = await adminPanel.text();
    check("admin panel lists studios", adminHtml.includes("Create a studio") && adminHtml.includes("alpha"));

    const metadata = (await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json()) as { resource?: string };
    check("protected resource", metadata.resource === `${base}/api/mcp`);
    const registered = await fetch(`${base}/api/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://127.0.0.1/callback"] }),
    });
    const client = (await registered.json()) as { client_id?: string };
    const verifier = randomBytes(32).toString("base64url");
    const approved = await fetch(`${base}/api/oauth/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.client_id ?? "",
        redirect_uri: "http://127.0.0.1/callback",
        state: "slot",
        code_challenge: pkceS256(verifier),
        code_challenge_method: "S256",
        seat_key: clerk.token,
      }),
    });
    const redirected = new URL(approved.headers.get("location") ?? "http://127.0.0.1/missing");
    const code = redirected.searchParams.get("code") ?? "";
    check("seat login redirect", approved.status === 302 && redirected.searchParams.get("state") === "slot" && code.length > 0);
    const issued = (await (
      await fetch(`${base}/api/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: client.client_id ?? "",
          redirect_uri: "http://127.0.0.1/callback",
          code_verifier: verifier,
        }),
      })
    ).json()) as { access_token?: string };
    check("second account receives its seat key", issued.access_token === clerk.token);
    const reused = await fetch(`${base}/api/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: client.client_id ?? "",
        redirect_uri: "http://127.0.0.1/callback",
        code_verifier: verifier,
      }),
    });
    check("auth code is single use", reused.status === 400);
    const accountLogin = await fetch(`${base}/api/oauth/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.client_id ?? "",
        redirect_uri: "http://127.0.0.1/callback",
        state: "slot",
        code_challenge: pkceS256(verifier),
        code_challenge_method: "S256",
        seat_key: ALPHA,
      }),
    });
    check("account key is not a seat login", accountLogin.status === 400);
    try {
      await mcp(base, clerk.token, "tools/call", {
        name: "register_doorbell",
        arguments: { doorbell_url: "http://10.1.1.1/hook" },
      });
      check("private doorbell refused", false);
    } catch (error) {
      check("private doorbell refused", (error as { code?: string }).code === "invalid");
    }

    await mcp(base, editor.token, "tools/call", {
      name: "send",
      arguments: { to_studio: "beta", to_seat: "lead", intent: "ask", summary: "Smoke hello." },
    });
    check("only lead woken", leadWake.hits.length === 1 && editorWake.hits.length === 0 && clerkWake.hits.length === 0);

    const inbox = (await mcp(base, lead.token, "tools/call", { name: "inbox", arguments: {} })) as {
      messages: { id: string }[];
    };
    check("lead inbox", inbox.messages.length === 1 && inbox.messages[0]?.id.startsWith("msg_"));
    await mcp(base, lead.token, "tools/call", { name: "ack", arguments: { id: inbox.messages[0]!.id } });
    const afterAck = (await mcp(base, lead.token, "tools/call", { name: "inbox", arguments: {} })) as { messages: unknown[] };
    check("ack clears inbox", afterAck.messages.length === 0);

    const a2a = await fetch(`${base}/api/a2a`, {
      method: "POST",
      headers: { authorization: `Bearer ${lead.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "a2a-1",
        method: "message/send",
        params: {
          message: {
            role: "user",
            parts: [{ kind: "data", data: { to: { studio: "alpha", seat: "editor" }, intent: "offer", summary: "From A2A." } }],
          },
        },
      }),
    });
    check("a2a send", a2a.ok);
    const editorInbox = (await mcp(base, editor.token, "tools/call", { name: "inbox", arguments: {} })) as {
      messages: { summary: string }[];
    };
    check("a2a landed in mcp inbox", editorInbox.messages.some((message) => message.summary === "From A2A."));
    check("a2a woke only editor", editorWake.hits.length === 1 && clerkWake.hits.length === 0);

    try {
      await mcp(base, editor.token, "tools/call", {
        name: "send",
        arguments: { to_studio: "beta", to_seat: "lead", intent: "ask", summary: "x".repeat(20), body: "y".repeat(BODY_MAX_BYTES + 1) },
      });
      check("body over 4 KB refused", false);
    } catch (error) {
      check("body over 4 KB refused", (error as { code?: string }).code === "too_large");
    }

    const artifact = (await mcp(base, editor.token, "tools/call", {
      name: "put_artifact",
      arguments: { content_base64: Buffer.from("smoke-bytes").toString("base64"), content_type: "text/plain" },
    })) as { artifact_ref: { url: string } };
    const downloaded = await fetch(artifact.artifact_ref.url);
    check("artefact round trip", downloaded.ok && (await downloaded.text()) === "smoke-bytes");

    try {
      await mcp(base, editor.token, "tools/call", {
        name: "put_artifact",
        arguments: { content_base64: Buffer.alloc(ARTIFACT_MAX_BYTES + 1, 1).toString("base64"), content_type: "application/octet-stream" },
      });
      check("artefact over 3 MB refused", false);
    } catch (error) {
      check("artefact over 3 MB refused", (error as { code?: string }).code === "too_large");
    }

    const invite = (await mcp(base, editor.token, "tools/call", { name: "invite", arguments: {} })) as {
      token: string;
      address: { studio: string; seat: string };
    };
    const signed = (await mcp(base, null, "tools/call", {
      name: "sign_in",
      arguments: { token: invite.token, doorbell_url: buildWake.url },
    })) as { token: string; address: { seat: string } };
    check("sign-in announces only editor", editorWake.hits.length === 2 && clerkWake.hits.length === 0 && leadWake.hits.length === 1);
    await mcp(base, signed.token, "tools/call", {
      name: "send",
      arguments: { to_studio: "alpha", to_seat: "editor", intent: "offer", summary: "Process signed in." },
    });
    await mcp(base, editor.token, "tools/call", {
      name: "send",
      arguments: { to_studio: "temp", to_seat: signed.address.seat, intent: "ask", summary: "Go ahead." },
    });
    check("two-way wakes temporary seat and editor", buildWake.hits.length === 1 && editorWake.hits.some((hit) => hit.summary === "Process signed in."));
    await mcp(base, signed.token, "tools/call", { name: "close", arguments: { temp_seat: signed.address.seat } });
    try {
      await mcp(base, editor.token, "tools/call", {
        name: "send",
        arguments: { to_studio: "temp", to_seat: signed.address.seat, intent: "ask", summary: "Still there?" },
      });
      check("closed address refused", false);
    } catch (error) {
      check("closed address refused", (error as { code?: string }).code === "closed");
    }

    const stale = (await mcp(base, editor.token, "tools/call", { name: "invite", arguments: {} })) as { token: string };
    const beforeIdle = editorWake.hits.length;
    await new Promise((resolve) => setTimeout(resolve, 5000));
    try {
      await mcp(base, null, "tools/call", { name: "sign_in", arguments: { token: stale.token } });
      check("unused invite expires quietly", false);
    } catch (error) {
      check("unused invite expires quietly", (error as { code?: string }).code === "closed" && editorWake.hits.length === beforeIdle);
    }

    const brief = (await mcp(base, editor.token, "tools/call", { name: "invite", arguments: {} })) as { token: string };
    const briefSession = (await mcp(base, null, "tools/call", { name: "sign_in", arguments: { token: brief.token } })) as { token: string };
    await new Promise((resolve) => setTimeout(resolve, 6000));
    try {
      await mcp(base, briefSession.token, "tools/call", {
        name: "send",
        arguments: { to_studio: "alpha", to_seat: "editor", intent: "ask", summary: "late" },
      });
      check("idle temp seat closes", false);
    } catch (error) {
      check("idle temp seat closes", (error as { code?: string }).code === "closed");
    }

    await stop(hub.child);
    env.A2A_BRIDGE_KILL_SWITCH = "1";
    hub = startHub(env);
    await waitFor(`${base}/api/me`, hub.child);
    const stillThere = (await mcp(base, lead.token, "tools/call", { name: "inbox", arguments: { acked: "all" } })) as {
      messages: unknown[];
    };
    check("kill switch still allows inbox", Array.isArray(stillThere.messages));
    try {
      await mcp(base, editor.token, "tools/call", {
        name: "send",
        arguments: { to_studio: "beta", to_seat: "lead", intent: "ask", summary: "should fail" },
      });
      check("kill switch blocks send", false);
    } catch (error) {
      check("kill switch blocks send", (error as { code?: string }).code === "kill_switch");
    }
  } catch (error) {
    console.error(error);
    console.error(hub.log());
    failures.push("smoke crashed");
  } finally {
    await stop(hub.child);
    editorWake.close();
    clerkWake.close();
    leadWake.close();
    buildWake.close();
    await rm(dataDir, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`Smoke failed: ${failures.join(", ")}`);
    process.exit(1);
  }
  console.log("Smoke passed.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
