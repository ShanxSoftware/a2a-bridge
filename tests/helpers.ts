import type { Config } from "../src/lib/config.ts";
import { hashKey } from "../src/lib/ids.ts";
import { Store } from "../src/lib/store.ts";

export function testConfig(dir: string, extra: Partial<Config> = {}): Config {
  return {
    adminKey: "admin-account-key",
    adminKeyPrevious: "admin-previous-key",
    killSwitch: false,
    retentionDays: 30,
    inviteTtlHours: 24,
    tempIdleDays: 30,
    signingSecret: "test-signing-secret",
    dataDir: dir,
    allowLoopbackDoorbell: true,
    doorbellFallback: () => ({}),
    ...extra,
  };
}

export async function seedStudio(store: Store, id: string, key: string, previous?: string): Promise<void> {
  await store.putStudio({
    id,
    keyHash: hashKey(key),
    previousKeyHash: previous ? hashKey(previous) : null,
    label: id,
    createdAt: "2026-10-03T00:00:00.000Z",
    disabled: false,
    disabledAt: null,
  });
}
