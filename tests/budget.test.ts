import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runWithRequest, withDeadline } from "../src/lib/budget.ts";
import type { Config } from "../src/lib/config.ts";
import { createFetchDoorbell } from "../src/lib/doorbell.ts";
import { HubError } from "../src/lib/errors.ts";
import { Hub } from "../src/lib/hub.ts";
import { type Kv, LocalKv } from "../src/lib/kv.ts";
import { redact } from "../src/lib/report.ts";
import { Store } from "../src/lib/store.ts";
import { seedStudio, testConfig } from "./helpers.ts";

class CountingKv implements Kv {
  readonly lists: string[] = [];

  constructor(private readonly inner: Kv) {}

  get(key: string): Promise<Buffer | null> {
    return this.inner.get(key);
  }

  put(key: string, body: Buffer): Promise<void> {
    return this.inner.put(key, body);
  }

  del(key: string): Promise<void> {
    return this.inner.del(key);
  }

  async list(prefix: string): Promise<string[]> {
    this.lists.push(prefix);
    return this.inner.list(prefix);
  }
}

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-budget-"));
  const clock = { now: new Date("2026-10-03T00:00:00.000Z") };
  const config: Config = testConfig(dir);
  await seedStudio(new Store(new LocalKv(dir)), "alpha", "alpha-account-key");
  const counting = new CountingKv(new LocalKv(dir));
  const hub = new Hub(new Store(counting), config, {
    async post() {
      return "skipped";
    },
  }, () => clock.now, "http://hub.test");
  const alpha = await hub.authenticate("alpha-account-key");
  const clerk = await hub.addSeat(alpha, { seat: "clerk" });
  const editor = await hub.addSeat(alpha, { seat: "editor", manager: true });
  counting.lists.length = 0;
  return {
    hub,
    clock,
    counting,
    clerk: clerk.token,
    editor: editor.token,
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function listed(counting: CountingKv, prefix: string): number {
  return counting.lists.filter((item) => item === prefix).length;
}

test("a full retention pass waits 24 hours, and inbox still reads the mailbox", async () => {
  const fx = await fixture();
  try {
    await runWithRequest(async () => {
      const clerk = await fx.hub.authenticate(fx.clerk);
      await fx.hub.inbox(clerk);
    });
    assert.equal(listed(fx.counting, "messages/"), 1);
    assert.equal(listed(fx.counting, "audit/"), 0);
    assert.equal(listed(fx.counting, "seats/"), 1);

    fx.counting.lists.length = 0;
    fx.clock.now = new Date(fx.clock.now.getTime() + 23 * 60 * 60 * 1000);
    await fx.hub.authenticate(fx.clerk);
    assert.equal(listed(fx.counting, "messages/"), 0);

    fx.counting.lists.length = 0;
    fx.clock.now = new Date(fx.clock.now.getTime() + 60 * 60 * 1000);
    await runWithRequest(async () => {
      const clerk = await fx.hub.authenticate(fx.clerk);
      await fx.hub.inbox(clerk);
    });
    assert.equal(listed(fx.counting, "messages/"), 1);
    assert.equal(listed(fx.counting, "audit/"), 1);
  } finally {
    await fx.cleanup();
  }
});

test("the call budget rejects with timeout when the work does not finish", async () => {
  await assert.rejects(
    () => withDeadline(new Promise(() => {}), 20),
    (error: HubError) => error instanceof HubError && error.code === "timeout",
  );
});

test("error reports are redacted, visible to a manager, and hidden from other seats", async () => {
  const fx = await fixture();
  try {
    const cleaned = redact("failed bearer sekret-token in C:\\Users\\example\\proj\\file.ts and /Users/example/file.ts");
    assert.equal(cleaned.includes("sekret"), false);
    assert.equal(cleaned.includes("example"), false);
    assert.match(cleaned, /\[redacted\]/);

    const alpha = await fx.hub.authenticate("alpha-account-key");
    await fx.hub.recordFailure({
      code: "timeout",
      message: "The hub did not finish within 30 seconds.",
      method: "POST",
      route: "/api/mcp",
      detail: "HubError: timeout",
      fingerprint: "0123456789abcdef",
    });
    const reports = await fx.hub.listErrors(alpha);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.route, "/api/mcp");
    assert.equal(reports[0]?.code, "timeout");

    const editor = await fx.hub.authenticate(fx.editor);
    assert.equal((await fx.hub.listErrors(editor)).length, 1);
    const clerk = await fx.hub.authenticate(fx.clerk);
    await assert.rejects(() => fx.hub.listErrors(clerk), (error: HubError) => error.code === "forbidden");

    fx.clock.now = new Date(fx.clock.now.getTime() + 31 * 24 * 60 * 60 * 1000);
    await fx.hub.authenticate(fx.clerk);
    assert.equal((await fx.hub.listErrors(alpha)).length, 0);
  } finally {
    await fx.cleanup();
  }
});

test("an artefact content type cannot break a response header", async () => {
  const fx = await fixture();
  try {
    const clerk = await fx.hub.authenticate(fx.clerk);
    await assert.rejects(
      () => fx.hub.putArtifact(clerk, { bytes: Buffer.from("hi"), contentType: "text/plain\r\nX-Injected: yes" }),
      (error: HubError) => error.code === "invalid",
    );
  } finally {
    await fx.cleanup();
  }
});

test("a store row that is not JSON is skipped", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-budget-"));
  try {
    const kv = new LocalKv(dir);
    const kept = {
      id: "err_ok",
      at: "2026-10-03T00:00:00.000Z",
      code: "timeout",
      message: "kept",
      method: "POST",
      route: "/api/mcp",
      fingerprint: "abc",
      detail: "HubError: timeout",
    };
    await kv.put("errors/err_bad.json", Buffer.from("{"));
    await kv.put("errors/err_ok.json", Buffer.from(JSON.stringify(kept)));
    const rows = await new Store(kv).listErrors();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.id, "err_ok");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a doorbell post does not follow a redirect", async () => {
  let redirect: RequestRedirect | undefined;
  const doorbell = createFetchDoorbell(async (_url, init) => {
    redirect = init?.redirect;
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
  });
  const status = await doorbell.post("https://wake.test/hook", undefined, { ok: true });
  assert.equal(redirect, "manual");
  assert.equal(status, "failed");
});
