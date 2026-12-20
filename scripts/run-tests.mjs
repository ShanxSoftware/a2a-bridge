import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

export async function listTestFiles(testsDir) {
  const found = [];

  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err && err.code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
        found.push(full);
      }
    }
  }

  await walk(testsDir);
  found.sort((a, b) => a.localeCompare(b));
  return found;
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

async function main() {
  const files = await listTestFiles(path.join(REPO_ROOT, "tests"));
  if (files.length === 0) {
    console.error("run-tests: no *.test.ts files under tests/");
    process.exit(1);
  }
  console.error(`run-tests: ${files.length} files`);
  const child = spawn(process.execPath, ["--import", "tsx", "--test", ...files], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  child.on("error", (err) => {
    console.error(err.message);
    process.exit(1);
  });
  child.on("exit", (code) => {
    process.exit(code ?? 1);
  });
}

if (isDirectRun()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
