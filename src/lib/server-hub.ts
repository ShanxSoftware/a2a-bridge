import { BlobKv } from "./blob-kv";
import { loadConfig } from "./config";
import { createFetchDoorbell } from "./doorbell";
import { Hub } from "./hub";
import { LocalKv } from "./kv";
import { Store } from "./store";

let pending: Promise<Hub> | null = null;

export function getHub(): Promise<Hub> {
  if (!pending) {
    pending = (async () => {
      const config = await loadConfig();
      const kv = config.blobToken ? new BlobKv(config.blobToken) : new LocalKv(config.dataDir);
      return new Hub(new Store(kv), config, createFetchDoorbell());
    })();
  }
  return pending;
}

export function resetHubCache(): void {
  pending = null;
}

export function requestOrigin(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  return `${proto}://${host}`;
}
