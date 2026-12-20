import {
  type ArtifactRecord,
  type AuditRecord,
  type ErrorReport,
  type HubMessage,
  type OAuthClientRecord,
  type OAuthCodeRecord,
  type SeatRecord,
  type Studio,
  type StudioRecord,
  type TempSeat,
} from "./types";
import { createMutex, type Kv } from "./kv";

function json<T>(value: T): Buffer {
  return Buffer.from(JSON.stringify(value));
}

async function readJson<T>(kv: Kv, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, "")) as T;
  } catch {
    console.error("skipping unreadable store row", key);
    return null;
  }
}

const READ_CONCURRENCY = 8;

async function mapLimited<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(READ_CONCURRENCY, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

async function readPrefixed<T>(kv: Kv, prefix: string): Promise<Array<{ key: string; value: T }>> {
  const keys = (await kv.list(prefix)).filter((key) => key.endsWith(".json"));
  const values = await mapLimited(keys, (key) => readJson<T>(kv, key));
  const rows: Array<{ key: string; value: T }> = [];
  for (let index = 0; index < keys.length; index += 1) {
    const value = values[index];
    if (value) rows.push({ key: keys[index] as string, value });
  }
  return rows;
}

export class Store {
  private readonly lock = createMutex();

  constructor(private readonly kv: Kv) {}

  studioKey(studio: Studio): string {
    return `studios/${studio}.json`;
  }

  seatKey(studio: Studio, seat: string): string {
    return `seats/${studio}/${seat}.json`;
  }

  getStudio(studio: Studio): Promise<StudioRecord | null> {
    return readJson(this.kv, this.studioKey(studio));
  }

  putStudio(studio: StudioRecord): Promise<void> {
    return this.lock(() => this.kv.put(this.studioKey(studio.id), json(studio)));
  }

  async listStudios(): Promise<StudioRecord[]> {
    const studios = (await readPrefixed<StudioRecord>(this.kv, "studios/")).map((row) => row.value);
    studios.sort((a, b) => a.id.localeCompare(b.id));
    return studios;
  }

  async listSeats(studio?: Studio): Promise<SeatRecord[]> {
    const prefix = studio ? `seats/${studio}/` : "seats/";
    const seats = (await readPrefixed<SeatRecord>(this.kv, prefix)).map((row) => row.value);
    seats.sort((a, b) => a.seat.localeCompare(b.seat));
    return seats;
  }

  getSeat(studio: Studio, seat: string): Promise<SeatRecord | null> {
    return readJson(this.kv, this.seatKey(studio, seat));
  }

  putSeat(seat: SeatRecord): Promise<void> {
    return this.lock(() => this.kv.put(this.seatKey(seat.studio, seat.seat), json(seat)));
  }

  deleteSeat(studio: Studio, seat: string): Promise<void> {
    return this.lock(() => this.kv.del(this.seatKey(studio, seat)));
  }

  async findSeatByTokenHash(hash: string): Promise<SeatRecord | null> {
    const seats = await this.listSeats();
    return seats.find((seat) => seat.keyHash === hash) ?? null;
  }

  async putMessage(message: HubMessage): Promise<void> {
    await this.lock(() => this.kv.put(`messages/${message.id}.json`, json(message)));
  }

  getMessage(id: string): Promise<HubMessage | null> {
    return readJson(this.kv, `messages/${id}.json`);
  }

  async listMessages(): Promise<HubMessage[]> {
    const messages = (await readPrefixed<HubMessage>(this.kv, "messages/")).map((row) => row.value);
    messages.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return messages;
  }

  async putArtifact(record: ArtifactRecord, bytes: Buffer): Promise<void> {
    await this.lock(async () => {
      await this.kv.put(`artifacts/${record.id}.json`, json(record));
      await this.kv.put(`artifact-bytes/${record.id}`, bytes);
    });
  }

  getArtifact(id: string): Promise<ArtifactRecord | null> {
    return readJson(this.kv, `artifacts/${id}.json`);
  }

  getArtifactBytes(id: string): Promise<Buffer | null> {
    return this.kv.get(`artifact-bytes/${id}`);
  }

  async putTemp(temp: TempSeat): Promise<void> {
    await this.lock(async () => {
      await this.kv.put(`temps/${temp.id}.json`, json(temp));
      if (temp.inviteTokenHash) {
        await this.kv.put(`invite-hash/${temp.inviteTokenHash}`, Buffer.from(temp.id));
      }
      if (temp.tokenHash) {
        await this.kv.put(`temp-hash/${temp.tokenHash}`, Buffer.from(temp.id));
      }
    });
  }

  getTemp(id: string): Promise<TempSeat | null> {
    return readJson(this.kv, `temps/${id}.json`);
  }

  async tempIdForInviteHash(hash: string): Promise<string | null> {
    const raw = await this.kv.get(`invite-hash/${hash}`);
    return raw ? raw.toString("utf8") : null;
  }

  async tempIdForTokenHash(hash: string): Promise<string | null> {
    const raw = await this.kv.get(`temp-hash/${hash}`);
    return raw ? raw.toString("utf8") : null;
  }

  async listTemps(): Promise<TempSeat[]> {
    return (await readPrefixed<TempSeat>(this.kv, "temps/")).map((row) => row.value);
  }

  putOAuthClient(record: OAuthClientRecord): Promise<void> {
    return this.lock(() => this.kv.put(`oauth/clients/${record.clientId}.json`, json(record)));
  }

  getOAuthClient(clientId: string): Promise<OAuthClientRecord | null> {
    return readJson(this.kv, `oauth/clients/${clientId}.json`);
  }

  putOAuthCode(hash: string, record: OAuthCodeRecord): Promise<void> {
    return this.lock(() => this.kv.put(`oauth/codes/${hash}.json`, json(record)));
  }

  async takeOAuthCode(hash: string): Promise<OAuthCodeRecord | null> {
    return this.lock(async () => {
      const key = `oauth/codes/${hash}.json`;
      const record = await readJson<OAuthCodeRecord>(this.kv, key);
      if (record) await this.kv.del(key);
      return record;
    });
  }

  async deleteExpiredOAuthCodes(nowIso: string): Promise<void> {
    for (const row of await readPrefixed<OAuthCodeRecord>(this.kv, "oauth/codes/")) {
      if (row.value.expiresAt < nowIso) await this.kv.del(row.key);
    }
  }

  async putAudit(record: AuditRecord): Promise<void> {
    await this.lock(() => this.kv.put(`audit/${record.id}.json`, json(record)));
  }

  async listAudit(): Promise<AuditRecord[]> {
    const rows = (await readPrefixed<AuditRecord>(this.kv, "audit/")).map((row) => row.value);
    rows.sort((a, b) => b.at.localeCompare(a.at));
    return rows;
  }

  putError(report: ErrorReport): Promise<void> {
    return this.kv.put(`errors/${report.id}.json`, json(report));
  }

  async listErrors(): Promise<ErrorReport[]> {
    return (await readPrefixed<ErrorReport>(this.kv, "errors/")).map((row) => row.value);
  }

  async getSweepStamp(): Promise<string | null> {
    const record = await readJson<{ at?: string }>(this.kv, "meta/sweep.json");
    return record?.at || null;
  }

  putSweepStamp(at: string): Promise<void> {
    return this.kv.put("meta/sweep.json", json({ at }));
  }

  async expireOlderThan(cutoffIso: string): Promise<HubMessage[]> {
    return this.lock(async () => {
      const messages = await readPrefixed<HubMessage>(this.kv, "messages/");
      const kept: HubMessage[] = [];
      const liveArtifactIds = new Set<string>();
      for (const row of messages) {
        if (row.value.created_at < cutoffIso) {
          await this.kv.del(row.key);
          continue;
        }
        kept.push(row.value);
        if (row.value.artifact_ref) liveArtifactIds.add(row.value.artifact_ref.id);
      }
      kept.sort((a, b) => b.created_at.localeCompare(a.created_at));

      for (const row of await readPrefixed<AuditRecord>(this.kv, "audit/")) {
        if (row.value.at < cutoffIso) await this.kv.del(row.key);
      }
      for (const row of await readPrefixed<ErrorReport>(this.kv, "errors/")) {
        if (row.value.at < cutoffIso) await this.kv.del(row.key);
      }
      for (const row of await readPrefixed<ArtifactRecord>(this.kv, "artifacts/")) {
        if (row.value.createdAt < cutoffIso && !liveArtifactIds.has(row.value.id)) {
          await this.kv.del(row.key);
          await this.kv.del(`artifact-bytes/${row.value.id}`);
        }
      }
      return kept;
    });
  }
}
