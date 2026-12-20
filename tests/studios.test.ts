import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { HubError } from "../src/lib/errors.ts";
import { Hub } from "../src/lib/hub.ts";
import { hashKey } from "../src/lib/ids.ts";
import { LocalKv } from "../src/lib/kv.ts";
import { allowLoopbackDoorbell } from "../src/lib/config.ts";
import { assertDoorbellUrl, assertStudioId } from "../src/lib/policy.ts";
import { Store } from "../src/lib/store.ts";
import { testConfig } from "./helpers.ts";

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-studios-"));
  const store = new Store(new LocalKv(dir));
  const config = testConfig(dir);
  const hub = new Hub(store, config, {
    async post() {
      return "skipped";
    },
  });
  return {
    dir,
    store,
    hub,
    config,
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("studio ids are lowercase slugs and reserved names are refused", () => {
  assert.equal(assertStudioId("Alpha"), "alpha");
  assert.throws(() => assertStudioId("temp"), HubError);
  assert.throws(() => assertStudioId("admin"), HubError);
  assert.throws(() => assertStudioId("-alpha"), HubError);
  assert.throws(() => assertStudioId("alpha_lab"), HubError);
});

test("loopback doorbells follow the explicit env flag", () => {
  assert.equal(allowLoopbackDoorbell({ NODE_ENV: "production" }), false);
  assert.equal(allowLoopbackDoorbell({ NODE_ENV: "development" }), true);
  assert.equal(allowLoopbackDoorbell({ NODE_ENV: "production", A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL: "1" }), true);
  assert.equal(allowLoopbackDoorbell({ NODE_ENV: "development", A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL: "0" }), false);
  assert.throws(() => assertDoorbellUrl("http://127.0.0.1/wake", false), HubError);
  assert.match(assertDoorbellUrl("http://127.0.0.1/wake", true) ?? "", /127\.0\.0\.1/);
});

test("admin can create, list, disable, enable, and rotate a studio key", async () => {
  const fx = await fixture();
  try {
    await assert.rejects(() => fx.hub.listStudios("wrong"), (error: HubError) => error.code === "unauthorized");
    const created = await fx.hub.createStudio("admin-account-key", { id: "alpha", label: "Alpha studio" });
    assert.equal(created.studio.id, "alpha");
    assert.equal(created.token.length > 20, true);
    const stored = await fx.store.getStudio("alpha");
    assert.equal(stored?.keyHash, hashKey(created.token));
    assert.equal(JSON.stringify(stored).includes(created.token), false);

    const listed = await fx.hub.listStudios("admin-previous-key");
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.label, "Alpha studio");

    const account = await fx.hub.authenticate(created.token);
    assert.equal(account.kind, "account");
    const seat = await fx.hub.addSeat(account, { seat: "editor", manager: true });
    const rotated = await fx.hub.rotateStudioKey("admin-account-key", "alpha");
    const previous = await fx.hub.authenticate(created.token);
    assert.equal(previous.kind, "account");
    const current = await fx.hub.authenticate(rotated.token);
    assert.equal(current.kind, "account");
    const again = await fx.hub.rotateStudioKey("admin-account-key", "alpha");
    await assert.rejects(() => fx.hub.authenticate(created.token), (error: HubError) => error.code === "unauthorized");
    const stillPrevious = await fx.hub.authenticate(rotated.token);
    assert.equal(stillPrevious.kind, "account");
    assert.equal((await fx.hub.authenticate(again.token)).kind, "account");
    assert.equal((await fx.hub.authenticate(seat.token)).kind, "seat");

    await fx.hub.updateStudio("admin-account-key", "alpha", { disabled: true, label: "Paused" });
    await assert.rejects(() => fx.hub.authenticate(again.token), (error: HubError) => error.code === "unauthorized");
    await assert.rejects(() => fx.hub.authenticate(seat.token), (error: HubError) => error.code === "unauthorized");
    const disabled = await fx.store.getStudio("alpha");
    assert.equal(disabled?.disabled, true);
    assert.equal(Boolean(disabled?.disabledAt), true);

    await fx.hub.updateStudio("admin-account-key", "alpha", { disabled: false });
    assert.equal((await fx.hub.authenticate(again.token)).kind, "account");
    assert.equal((await fx.hub.authenticate(seat.token)).kind, "seat");
  } finally {
    await fx.cleanup();
  }
});

test("a disabled studio cannot receive a message", async () => {
  const fx = await fixture();
  try {
    const alpha = await fx.hub.createStudio("admin-account-key", { id: "alpha" });
    const beta = await fx.hub.createStudio("admin-account-key", { id: "beta" });
    const editor = await fx.hub.addSeat(await fx.hub.authenticate(alpha.token), { seat: "editor" });
    await fx.hub.addSeat(await fx.hub.authenticate(beta.token), { seat: "lead" });
    await fx.hub.updateStudio("admin-account-key", "beta", { disabled: true });
    const editorPrincipal = await fx.hub.authenticate(editor.token);
    await assert.rejects(
      () =>
        fx.hub.send(editorPrincipal, {
          to: { studio: "beta", seat: "lead" },
          intent: "ask",
          summary: "hello",
        }),
      (error: HubError) => error.code === "forbidden",
    );
  } finally {
    await fx.cleanup();
  }
});
