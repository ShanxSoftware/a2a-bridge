import { lookup } from "node:dns/promises";
import { isBlockedDoorbellHost } from "./policy";
import type { DoorbellStatus, HubMessage } from "./types";

export interface DoorbellPoster {
  post(url: string, secret: string | undefined, body: unknown): Promise<Exclude<DoorbellStatus, "none">>;
}

export function createFetchDoorbell(fetchImpl: typeof fetch = fetch): DoorbellPoster {
  return {
    async post(url, secret, body) {
      if (!url) return "skipped";
      if (await pointsAtPrivateAddress(url)) return "failed";
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          redirect: "manual",
          headers: {
            "content-type": "application/json",
            ...(secret ? { authorization: `Bearer ${secret}` } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        });
        return response.ok ? "sent" : "failed";
      } catch {
        return "failed";
      }
    },
  };
}

async function pointsAtPrivateAddress(url: string): Promise<boolean> {
  if (!process.env.VERCEL) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const hostname = new URL(url).hostname;
    const lookedUp = lookup(hostname, { all: true, verbatim: true });
    lookedUp.catch(() => undefined);
    const records = await Promise.race([
      lookedUp,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("dns")), 2000);
      }),
    ]);
    return records.length === 0 || records.some((record) => isBlockedDoorbellHost(record.address));
  } catch {
    return true;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function doorbellPayload(message: HubMessage): Record<string, unknown> {
  return {
    bridge: "a2a-bridge",
    message_id: message.id,
    from: message.from,
    to: message.to,
    intent: message.intent,
    summary: message.summary,
    needs_human: message.needs_human,
    artifact_id: message.artifact_ref?.id ?? null,
  };
}
