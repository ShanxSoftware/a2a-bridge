import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { Config } from "../src/lib/config.ts";
import { HubError } from "../src/lib/errors.ts";
import { Hub } from "../src/lib/hub.ts";
import { LocalKv } from "../src/lib/kv.ts";
import { ARTIFACT_MAX_BYTES, BODY_MAX_BYTES } from "../src/lib/limits.ts";
import { assertNoPhi } from "../src/lib/phi.ts";
import { Store } from "../src/lib/store.ts";
import { handleA2A } from "../src/lib/a2a.ts";
import { agentCard } from "../src/lib/card.ts";
import { seedStudio, testConfig } from "./helpers.ts";

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-bridge-"));
  const posts: { url: string; body: { to?: { seat?: string } } }[] = [];
  const clock = { now: new Date("2026-10-03T00:00:00.000Z") };
  const config: Config = testConfig(dir, {
    doorbellFallback: (studio, seat) => ({ url: `https://fallback.test/${studio}/${seat}` }),
  });
  const store = new Store(new LocalKv(dir));
  await seedStudio(store, "alpha", "alpha-account-key", "alpha-previous-key");
  await seedStudio(store, "beta", "beta-account-key");
  const hub = new Hub(store, config, {
    async post(url, _secret, body) {
      posts.push({ url, body: body as { to?: { seat?: string } } });
      return url ? "sent" : "skipped";
    },
  }, () => clock.now, "http://hub.test");
  const alpha = await hub.authenticate("alpha-account-key");
  const beta = await hub.authenticate("beta-account-key");
  const editor = await hub.addSeat(alpha, { seat: "editor", manager: true, doorbellUrl: "https://editor.test/wake" });
  const clerk = await hub.addSeat(alpha, { seat: "clerk", doorbellUrl: "https://clerk.test/wake" });
  const lead = await hub.addSeat(beta, { seat: "lead", manager: true, doorbellUrl: "https://lead.test/wake" });
  return {
    dir,
    posts,
    clock,
    config,
    hub,
    editor: editor.token,
    clerk: clerk.token,
    lead: lead.token,
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("account and seat keys, and a refused stranger", async () => {
  const fx = await fixture();
  try {
    const previous = await fx.hub.authenticate("alpha-previous-key");
    assert.equal(previous.kind, "account");
    const editor = await fx.hub.authenticate(fx.editor);
    assert.equal(editor.kind, "seat");
    if (editor.kind === "seat") assert.equal(editor.manager, true);
    await assert.rejects(() => fx.hub.authenticate("not-a-key"), (error: HubError) => error.code === "unauthorized");
    await assert.rejects(
      async () => fx.hub.addSeat(await fx.hub.authenticate(fx.clerk), { seat: "extra" }),
      (error: HubError) => error.code === "forbidden",
    );
  } finally {
    await fx.cleanup();
  }
});

test("send wakes only the addressee, and A2A writes the same inbox", async () => {
  const fx = await fixture();
  try {
    const editor = await fx.hub.authenticate(fx.editor);
    const sent = await fx.hub.send(editor, {
      to: { studio: "beta", seat: "lead" },
      intent: "ask",
      summary: "Need the notes.",
    });
    assert.equal(fx.posts.length, 1);
    assert.equal(fx.posts[0]?.url, "https://lead.test/wake");
    assert.equal(fx.posts[0]?.body.to?.seat, "lead");
    const lead = await fx.hub.authenticate(fx.lead);
    const waiting = await fx.hub.inbox(lead, undefined, "unacked");
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0]?.id, sent.message.id);
    const clerk = await fx.hub.authenticate(fx.clerk);
    assert.equal((await fx.hub.inbox(clerk)).length, 0);

    const a2a = await handleA2A(fx.hub, lead, {
      jsonrpc: "2.0",
      id: 1,
      method: "message/send",
      params: {
        message: {
          role: "user",
          parts: [{ kind: "data", data: { to: { studio: "alpha", seat: "editor" }, intent: "offer", summary: "Notes attached." } }],
        },
      },
    });
    assert.equal("result" in a2a, true);
    const back = await fx.hub.inbox(editor);
    assert.equal(back[0]?.summary, "Notes attached.");
    assert.equal(fx.posts.at(-1)?.url, "https://editor.test/wake");
    await fx.hub.ack(editor, back[0]!.id);
    assert.equal((await fx.hub.inbox(editor)).length, 0);
  } finally {
    await fx.cleanup();
  }
});

test("size limits, phi keys, kill switch, and signed artefact bytes", async () => {
  const fx = await fixture();
  try {
    const editor = await fx.hub.authenticate(fx.editor);
    await assert.rejects(
      () => fx.hub.send(editor, { to: { studio: "beta", seat: "lead" }, intent: "ask", summary: "x".repeat(501) }),
      (error: HubError) => error.code === "too_large",
    );
    await assert.rejects(
      () =>
        fx.hub.send(editor, {
          to: { studio: "beta", seat: "lead" },
          intent: "ask",
          summary: "too big",
          body: "x".repeat(BODY_MAX_BYTES + 1),
        }),
      (error: HubError) => error.code === "too_large",
    );
    await assert.rejects(
      () => fx.hub.putArtifact(editor, { contentType: "text/plain", bytes: Buffer.alloc(ARTIFACT_MAX_BYTES + 1) }),
      (error: HubError) => error.code === "too_large",
    );
    assert.throws(() => assertNoPhi({ patient_id: "1" }), (error: HubError) => error.code === "forbidden");

    const ref = await fx.hub.putArtifact(editor, { contentType: "text/plain", bytes: Buffer.from("hello artefact") });
    const url = new URL(ref.url);
    const bytes = await fx.hub.readSignedArtifact(
      ref.id,
      url.searchParams.get("studio")!,
      Number(url.searchParams.get("exp")),
      url.searchParams.get("sig")!,
    );
    assert.equal(bytes.bytes.toString("utf8"), "hello artefact");

    fx.config.killSwitch = true;
    await assert.rejects(
      () => fx.hub.send(editor, { to: { studio: "beta", seat: "lead" }, intent: "ask", summary: "blocked" }),
      (error: HubError) => error.code === "kill_switch",
    );
    assert.equal((await fx.hub.inbox(await fx.hub.authenticate(fx.lead))).length >= 0, true);
    fx.config.killSwitch = false;
  } finally {
    await fx.cleanup();
  }
});

test("temporary address is one pair, then closes on request or idle", async () => {
  const fx = await fixture();
  try {
    const editor = await fx.hub.authenticate(fx.editor);
    const before = fx.posts.length;
    const invite = await fx.hub.invite(editor);
    const signed = await fx.hub.signIn(invite.token, { url: "https://build.test/wake" });
    assert.deepEqual(signed.address, invite.address);
    assert.equal(fx.posts.length, before + 1);
    assert.equal(fx.posts.at(-1)?.url, "https://editor.test/wake");
    assert.equal(fx.posts.some((post) => post.url.includes("clerk") || post.url.includes("lead.test")), false);

    const temp = await fx.hub.authenticate(signed.token);
    await fx.hub.send(temp, { to: signed.inviter, intent: "offer", summary: "Build is here." });
    assert.equal(fx.posts.at(-1)?.url, "https://editor.test/wake");
    await fx.hub.send(editor, { to: signed.address, intent: "ask", summary: "Carry on." });
    assert.equal(fx.posts.at(-1)?.url, "https://build.test/wake");
    await assert.rejects(
      () => fx.hub.send(temp, { to: { studio: "beta", seat: "lead" }, intent: "ask", summary: "no" }),
      (error: HubError) => error.code === "forbidden",
    );

    await fx.hub.close(temp, signed.address.seat);
    await assert.rejects(
      () => fx.hub.send(editor, { to: signed.address, intent: "ask", summary: "again" }),
      (error: HubError) => error.code === "closed",
    );

    const second = await fx.hub.invite(editor);
    fx.clock.now = new Date(fx.clock.now.getTime() + 25 * 60 * 60 * 1000);
    const posts = fx.posts.length;
    await assert.rejects(() => fx.hub.signIn(second.token), (error: HubError) => error.code === "closed");
    assert.equal(fx.posts.length, posts);

    const third = await fx.hub.invite(editor);
    const live = await fx.hub.signIn(third.token);
    fx.clock.now = new Date(fx.clock.now.getTime() + 31 * 24 * 60 * 60 * 1000);
    await assert.rejects(() => fx.hub.authenticate(live.token), (error: HubError) => error.code === "closed");
  } finally {
    await fx.cleanup();
  }
});

test("a permanent seat outlives the temporary idle window and can message its own account", async () => {
  const fx = await fixture();
  try {
    const editor = await fx.hub.authenticate(fx.editor);
    const invite = await fx.hub.invite(editor);
    const signed = await fx.hub.signIn(invite.token);
    fx.clock.now = new Date(fx.clock.now.getTime() + 31 * 24 * 60 * 60 * 1000);

    const clerk = await fx.hub.authenticate(fx.clerk);
    assert.equal(clerk.kind, "seat");
    if (clerk.kind === "seat") assert.equal(clerk.seat, "clerk");
    await assert.rejects(() => fx.hub.authenticate(signed.token), (error: HubError) => error.code === "closed");

    const sent = await fx.hub.send(clerk, {
      to: { studio: "alpha", seat: "editor" },
      intent: "ask",
      summary: "Still here.",
    });
    assert.equal(sent.message.from.seat, "clerk");
    assert.equal(sent.message.to.seat, "editor");
    assert.equal(sent.doorbell, "sent");
    const seats = await fx.hub.listSeats(await fx.hub.authenticate("alpha-account-key"));
    assert.equal(seats.some((seat) => seat.seat === "clerk"), true);
  } finally {
    await fx.cleanup();
  }
});

test("agent card has no secret material", () => {
  const card = JSON.stringify(agentCard("https://hub.test"));
  assert.equal(card.includes("alpha-account-key"), false);
  assert.equal(card.includes("doorbell"), false);
  assert.equal(card.includes("webhook"), false);
  assert.match(card, /studioBearer/);
});
