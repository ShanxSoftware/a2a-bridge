import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { listTestFiles } from "../scripts/run-tests.mjs";

test("listTestFiles returns nested *.test.ts files and skips the rest", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "a2a-run-tests-"));
  try {
    await mkdir(path.join(dir, "nested"));
    await mkdir(path.join(dir, ".hidden"));
    await mkdir(path.join(dir, "node_modules", "pkg"), { recursive: true });
    await writeFile(path.join(dir, "a.test.ts"), "");
    await writeFile(path.join(dir, "nested", "b.test.ts"), "");
    await writeFile(path.join(dir, "helper.ts"), "");
    await writeFile(path.join(dir, "notes.md"), "");
    await writeFile(path.join(dir, "c.test.tsx"), "");
    await writeFile(path.join(dir, ".hidden.test.ts"), "");
    await writeFile(path.join(dir, ".hidden", "d.test.ts"), "");
    await writeFile(path.join(dir, "node_modules", "pkg", "e.test.ts"), "");

    const files = await listTestFiles(dir);
    const expected = [path.join(dir, "a.test.ts"), path.join(dir, "nested", "b.test.ts")].sort((a, b) =>
      a.localeCompare(b),
    );
    assert.deepEqual(files, expected);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("listTestFiles returns nothing when the directory is missing", async () => {
  const missing = path.join(tmpdir(), "a2a-run-tests-missing", String(Date.now()));
  assert.deepEqual(await listTestFiles(missing), []);
});

test("npm test lists files in the runner instead of a shell glob", async () => {
  const raw = await readFile(new URL("../package.json", import.meta.url), "utf8");
  const pkg = JSON.parse(raw);
  assert.equal(pkg.scripts.test, "node scripts/run-tests.mjs");
  assert.equal(pkg.scripts.test.includes("*"), false);
});
