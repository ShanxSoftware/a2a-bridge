import assert from "node:assert/strict";
import test from "node:test";
import { HubError } from "../src/lib/errors.ts";
import { publicErrorMessage } from "../src/lib/http.ts";
import { isDeniedBlobRead } from "../src/lib/blob-kv.ts";

test("a private 403 is an access refusal, and other failures are not", () => {
  assert.equal(isDeniedBlobRead(new Error("Failed to fetch blob: 403 Forbidden")), true);
  assert.equal(isDeniedBlobRead(Object.assign(new Error("nope"), { name: "BlobAccessError" })), true);
  assert.equal(isDeniedBlobRead(new Error("Failed to fetch blob: 500 Internal Server Error")), false);
  assert.equal(isDeniedBlobRead(new Error("The requested blob does not exist")), false);
});

test("seat refusals keep a safe store reason and drop a credential", () => {
  assert.equal(
    publicErrorMessage(new HubError("invalid", "That seat is already authorised."), "fallback"),
    "That seat is already authorised.",
  );
  assert.equal(
    publicErrorMessage(new Error("Failed to fetch blob: 403 Forbidden"), "The seat could not be saved."),
    "Failed to fetch blob: 403 Forbidden",
  );
  assert.equal(
    publicErrorMessage(new Error("Authorization: Bearer vercel_blob_rw_secret"), "The seat could not be saved."),
    "The seat could not be saved.",
  );
});
