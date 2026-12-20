import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { HubError } from "./errors";
import { secretEquals } from "./ids";

export interface DoorbellTarget {
  url?: string;
  secret?: string;
}

export interface Config {
  adminKey?: string;
  adminKeyPrevious?: string;
  killSwitch: boolean;
  retentionDays: number;
  inviteTtlHours: number;
  tempIdleDays: number;
  signingSecret: string;
  dataDir: string;
  blobToken?: string;
  allowLoopbackDoorbell: boolean;
  doorbellFallback: (studio: string, seat: string) => DoorbellTarget;
}

function envDoorbell(studio: string, seat: string): DoorbellTarget {
  const studioKey = studio.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const seatKey = seat.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const specific = process.env[`DOORBELL_URL_${studioKey}__${seatKey}`]?.trim();
  const specificSecret = process.env[`DOORBELL_SECRET_${studioKey}__${seatKey}`]?.trim();
  if (specific) return { url: specific, secret: specificSecret || undefined };
  const fallback = process.env[`DOORBELL_URL_${studioKey}`]?.trim();
  const fallbackSecret = process.env[`DOORBELL_SECRET_${studioKey}`]?.trim();
  if (fallback) return { url: fallback, secret: fallbackSecret || undefined };
  return {};
}

export function allowLoopbackDoorbell(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL?.trim().toLowerCase();
  if (raw === "1" || raw === "true" || raw === "yes") return true;
  if (raw === "0" || raw === "false" || raw === "no") return false;
  return env.NODE_ENV !== "production";
}

let cachedSecret: Promise<string> | null = null;

export function loadSigningSecret(dataDir: string): Promise<string> {
  const fromEnv = process.env.A2A_BRIDGE_SIGNING_SECRET?.trim();
  if (fromEnv) return Promise.resolve(fromEnv);
  if (!cachedSecret) {
    cachedSecret = (async () => {
      const file = path.join(dataDir, "signing-secret");
      try {
        const existing = (await readFile(file, "utf8")).trim();
        if (existing) return existing;
      } catch {
      }
      await mkdir(dataDir, { recursive: true });
      const created = randomBytes(32).toString("base64url");
      await writeFile(file, created, { encoding: "utf8", flag: "wx" }).catch(async () => {
        const raced = (await readFile(file, "utf8")).trim();
        if (raced) return raced;
        throw new Error("Could not persist the signing secret.");
      });
      try {
        return (await readFile(file, "utf8")).trim();
      } catch {
        return created;
      }
    })();
  }
  return cachedSecret;
}

export async function loadConfig(): Promise<Config> {
  const dataDir = process.env.A2A_BRIDGE_DATA_DIR?.trim() || path.join(process.cwd(), ".data");
  if (process.env.VERCEL) {
    if (!process.env.A2A_BRIDGE_SIGNING_SECRET?.trim()) {
      throw new HubError("invalid", "Set A2A_BRIDGE_SIGNING_SECRET in the Vercel project.");
    }
    if (!process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
      throw new HubError("invalid", "Set BLOB_READ_WRITE_TOKEN in the Vercel project so the hub can keep seats and messages.");
    }
  }
  const retention = Number(process.env.A2A_BRIDGE_RETENTION_DAYS ?? "30");
  const inviteTtl = Number(process.env.A2A_BRIDGE_INVITE_TTL_HOURS ?? "24");
  const idle = Number(process.env.A2A_BRIDGE_TEMP_IDLE_DAYS ?? "30");
  return {
    adminKey: process.env.A2A_BRIDGE_ADMIN_KEY?.trim() || undefined,
    adminKeyPrevious: process.env.A2A_BRIDGE_ADMIN_KEY_PREVIOUS?.trim() || undefined,
    killSwitch: process.env.A2A_BRIDGE_KILL_SWITCH === "1",
    retentionDays: Number.isFinite(retention) && retention > 0 ? retention : 30,
    inviteTtlHours: Number.isFinite(inviteTtl) && inviteTtl > 0 ? inviteTtl : 24,
    tempIdleDays: Number.isFinite(idle) && idle > 0 ? idle : 30,
    signingSecret: await loadSigningSecret(dataDir),
    dataDir,
    blobToken: process.env.BLOB_READ_WRITE_TOKEN?.trim() || undefined,
    allowLoopbackDoorbell: allowLoopbackDoorbell(),
    doorbellFallback: envDoorbell,
  };
}

export function adminKeyMatches(config: Config, token: string): boolean {
  if (config.adminKey && secretEquals(config.adminKey, token)) return true;
  if (config.adminKeyPrevious && secretEquals(config.adminKeyPrevious, token)) return true;
  return false;
}
