import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("base64url")}`;
}

export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function hashKey(value: string): string {
  return sha256Hex(value);
}

export function tokenEquals(storedHex: string, presented: string): boolean {
  const hashed = hashKey(presented);
  const left = Buffer.from(storedHex, "hex");
  const right = Buffer.from(hashed, "hex");
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function secretEquals(expected: string, presented: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(presented);
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function signArtifact(secret: string, id: string, studio: string, exp: number): string {
  const sig = createHmac("sha256", secret).update(`${id}.${exp}.${studio}`).digest("base64url");
  return `/api/artifacts/${encodeURIComponent(id)}?exp=${exp}&studio=${encodeURIComponent(studio)}&sig=${sig}`;
}

export function verifyArtifact(
  secret: string,
  id: string,
  studio: string,
  exp: number,
  sig: string,
): boolean {
  const expected = createHmac("sha256", secret).update(`${id}.${exp}.${studio}`).digest("base64url");
  const left = Buffer.from(expected);
  const right = Buffer.from(sig);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
