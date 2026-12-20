import { del, get, list, put } from "@vercel/blob";
import type { Kv } from "./kv";

const PREFIX = "a2a-bridge/";

export class BlobKv implements Kv {
  constructor(private readonly token: string) {}

  private pathname(key: string): string {
    return `${PREFIX}${key}`;
  }

  async get(key: string): Promise<Buffer | null> {
    const pathname = this.pathname(key);
    const tokens: Array<string | undefined> = process.env.VERCEL ? [undefined, this.token] : [this.token];
    let denied: unknown;
    for (const token of tokens) {
      try {
        return await readBlob(pathname, token);
      } catch (error) {
        if (isMissing(error)) return null;
        if (!isDeniedBlobRead(error)) throw error;
        denied = error;
      }
    }
    if (await this.hasPathname(pathname)) throw denied;
    return null;
  }

  async put(key: string, body: Buffer): Promise<void> {
    await put(this.pathname(key), body, {
      access: "private",
      token: this.token,
      addRandomSuffix: false,
      allowOverwrite: true,
    });
  }

  async del(key: string): Promise<void> {
    try {
      await del(this.pathname(key), { token: this.token });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: this.pathname(prefix), token: this.token, cursor, limit: 1000 });
      for (const blob of page.blobs) {
        if (blob.pathname.startsWith(PREFIX)) keys.push(blob.pathname.slice(PREFIX.length));
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }

  private async hasPathname(pathname: string): Promise<boolean> {
    const page = await list({ prefix: pathname, token: this.token, limit: 20 });
    return page.blobs.some((blob) => blob.pathname === pathname);
  }
}

async function readBlob(pathname: string, token: string | undefined): Promise<Buffer | null> {
  const result = await get(
    pathname,
    token ? { access: "private", token, useCache: false } : { access: "private", useCache: false },
  );
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const chunks: Uint8Array[] = [];
  const reader = result.stream.getReader();
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    if (step.value) chunks.push(step.value);
  }
  return Buffer.concat(chunks);
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && String((error as { name: string }).name).includes("NotFound");
}

export function isDeniedBlobRead(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = "name" in error ? String((error as { name: unknown }).name) : "";
  if (name === "BlobAccessError") return true;
  const message = error instanceof Error ? error.message : "";
  return /\b403\b/.test(message) || /access denied/i.test(message);
}
