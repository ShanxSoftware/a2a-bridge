import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export interface Kv {
  get(key: string): Promise<Buffer | null>;
  put(key: string, body: Buffer): Promise<void>;
  del(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export class LocalKv implements Kv {
  constructor(private readonly root: string) {}

  private location(key: string): string {
    if (!key || key.includes("..") || path.isAbsolute(key)) {
      throw new Error("Refusing a store key that leaves the data directory.");
    }
    return path.join(this.root, ...key.split("/"));
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.location(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async put(key: string, body: Buffer): Promise<void> {
    const target = this.location(key);
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, body);
    await rename(tmp, target);
  }

  async del(key: string): Promise<void> {
    await rm(this.location(key), { force: true });
  }

  async list(prefix: string): Promise<string[]> {
    const root = this.location(prefix.endsWith("/") ? prefix.slice(0, -1) : prefix);
    const found: string[] = [];
    await walk(root, found);
    const base = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    return found.map((file) => file.slice(base.length).split(path.sep).join("/"));
  }
}

async function walk(dir: string, found: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, found);
    else if (!entry.name.endsWith(".tmp")) found.push(full);
  }
}

export function createMutex() {
  let chain = Promise.resolve();
  return function lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
