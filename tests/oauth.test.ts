import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { Config } from "../src/lib/config.ts";
import { createFetchDoorbell } from "../src/lib/doorbell.ts";
import { HubError } from "../src/lib/errors.ts";
import { Hub } from "../src/lib/hub.ts";
import { LocalKv } from "../src/lib/kv.ts";
import { OAuthGrantError, pkceS256 } from "../src/lib/oauth.ts";
import { assertDoorbellUrl } from "../src/lib/policy.ts";
import { Store } from "../src/lib/store.ts";
import { seedStudio, testConfig } from "./helpers.ts";

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-oauth-"));
  const posts: string[] = [];
  const config: Config = testConfig(dir);
  const store = new Store(new LocalKv(dir));
  await seedStudio(store, "alpha", "alpha-account-key");
  const hub = new Hub(
    store,
    config,
    createFetchDoorbell(async (url) => {
      posts.push(String(url));
      return new Response(null, { status: 204 });
    }),
  );
  return { hub, posts, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

function login(clientId: string, seatKey: string, verifier = randomBytes(32).toString("base64url")) {
  return {
    verifier,
    input: {
      clientId,
      redirectUri: "http://127.0.0.1/callback",
      state: "account-slot",
      codeChallenge: pkceS256(verifier),
      codeChallengeMethod: "S256",
      seatKey,
    },
  };
}

test("a public https doorbell is accepted, and private or plain http is refused", () => {
  assert.equal(assertDoorbellUrl("https://hooks.example.com/wake", false), "https://hooks.example.com/wake");
  assert.throws(() => assertDoorbellUrl("http://hooks.example.com/wake", false), HubError);
  assert.throws(() => assertDoorbellUrl("https://10.1.1.1/wake", false), HubError);
  assert.throws(() => assertDoorbellUrl("http://127.0.0.1/wake", false), HubError);
  assert.match(assertDoorbellUrl("http://127.0.0.1:9/wake", true) ?? "", /^http:\/\/127\.0\.0\.1:9\/wake$/);
  assert.equal(assertDoorbellUrl("https://fdroid.example.com/wake", false), "https://fdroid.example.com/wake");
  assert.throws(() => assertDoorbellUrl("https://[::ffff:127.0.0.1]/wake", false), HubError);
  assert.throws(() => assertDoorbellUrl("https://[fc00::1]/wake", false), HubError);
  assert.throws(() => assertDoorbellUrl("https://[febf::1]/wake", false), HubError);
  assert.equal(assertDoorbellUrl("https://[2001:db8::1]/wake", false), "https://[2001:db8::1]/wake");
});

test("an expired oauth code is deleted and a live one is kept", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-oauth-code-"));
  try {
    const store = new Store(new LocalKv(dir));
    const code = {
      clientId: "client",
      redirectUri: "http://127.0.0.1/callback",
      codeChallenge: "challenge",
      seatKeySeal: "sealed",
    };
    await store.putOAuthCode("abc", { ...code, expiresAt: "2026-10-03T00:00:00.000Z" });
    await store.putOAuthCode("live", { ...code, expiresAt: "2026-10-04T00:00:00.000Z" });
    await store.deleteExpiredOAuthCodes("2026-10-03T00:10:00.000Z");
    assert.equal(await store.takeOAuthCode("abc"), null);
    const kept = await store.takeOAuthCode("live");
    assert.equal(kept?.expiresAt, "2026-10-04T00:00:00.000Z");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("each seat login returns that seat key and leaves the other seat alone", async () => {
  const { hub, cleanup } = await fixture();
  try {
    const account = await hub.authenticate("alpha-account-key");
    const editor = await hub.addSeat(account, { seat: "editor", manager: true });
    const writer = await hub.addSeat(account, { seat: "writer" });
    const client = await hub.registerOAuthClient(["http://127.0.0.1/callback"]);
    const bad = login(client.client_id, "alpha-account-key");
    await assert.rejects(() => hub.beginSeatLogin(bad.input), (error: HubError) => error instanceof HubError && error.code === "forbidden");

    const writerLogin = login(client.client_id, writer.token);
    const location = new URL(await hub.beginSeatLogin(writerLogin.input));
    const code = location.searchParams.get("code") ?? "";
    assert.equal(location.searchParams.get("state"), "account-slot");
    const access = await hub.exchangeSeatLogin({
      code,
      clientId: client.client_id,
      redirectUri: "http://127.0.0.1/callback",
      verifier: writerLogin.verifier,
    });
    assert.equal(access, writer.token);
    const who = await hub.authenticate(access);
    assert.equal(who.kind === "seat" && who.seat, "writer");
    await assert.rejects(
      () =>
        hub.exchangeSeatLogin({
          code,
          clientId: client.client_id,
          redirectUri: "http://127.0.0.1/callback",
          verifier: writerLogin.verifier,
        }),
      OAuthGrantError,
    );

    const again = login(client.client_id, writer.token);
    const second = new URL(await hub.beginSeatLogin(again.input)).searchParams.get("code") ?? "";
    await assert.rejects(
      () =>
        hub.exchangeSeatLogin({
          code: second,
          clientId: client.client_id,
          redirectUri: "http://127.0.0.1/callback",
          verifier: `${again.verifier}nope`,
        }),
      OAuthGrantError,
    );
    const stillEditor = await hub.authenticate(editor.token);
    assert.equal(stillEditor.kind === "seat" && stillEditor.seat, "editor");
  } finally {
    await cleanup();
  }
});

test("a seat registers its own doorbell and cannot move another seat's", async () => {
  const { hub, posts, cleanup } = await fixture();
  try {
    const account = await hub.authenticate("alpha-account-key");
    const editor = await hub.addSeat(account, { seat: "editor", manager: true });
    const writer = await hub.addSeat(account, { seat: "writer" });
    const editorPrincipal = await hub.authenticate(editor.token);
    const writerPrincipal = await hub.authenticate(writer.token);
    await assert.rejects(
      () => hub.registerDoorbell(account, { doorbellUrl: "https://hooks.example.com/account" }),
      (error: HubError) => error instanceof HubError && error.code === "forbidden",
    );
    await hub.registerDoorbell(writerPrincipal, { doorbellUrl: "https://writer.example.com/hook", doorbellSecret: "ring" });
    await hub.registerDoorbell(editorPrincipal, { doorbellUrl: "https://editor.example.com/hook" });
    const missed = await hub.addSeat(account, { seat: "clerk" });
    const skipped = await hub.send(editorPrincipal, {
      to: { studio: "alpha", seat: "clerk" },
      intent: "ask",
      summary: "no hook yet",
    });
    assert.equal(skipped.doorbell, "skipped");
    const woke = await hub.send(await hub.authenticate(missed.token), {
      to: { studio: "alpha", seat: "writer" },
      intent: "ask",
      summary: "ring writer",
    });
    assert.equal(woke.doorbell, "sent");
    assert.deepEqual(posts, ["https://writer.example.com/hook"]);
    const saved = await hub.listSeats(account);
    assert.equal(saved.find((seat) => seat.seat === "writer")?.doorbell_url, "https://writer.example.com/hook");
    assert.equal(saved.find((seat) => seat.seat === "editor")?.doorbell_url, "https://editor.example.com/hook");
  } finally {
    await cleanup();
  }
});
