import { HubError } from "./errors";
import type { Party, Principal, SeatRecord, Studio, TempSeat } from "./types";
import { allowLoopbackDoorbell } from "./config";

const SEAT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const STUDIO_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RESERVED_STUDIOS = new Set(["temp", "admin"]);

function normaliseHost(host: string): string {
  const bare = host.toLowerCase().replace(/^\[|\]$/g, "");
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(bare);
  if (dotted?.[1]) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare);
  if (!hex?.[1] || !hex[2]) return bare;
  const value = (Number.parseInt(hex[1], 16) << 16) + Number.parseInt(hex[2], 16);
  return `${(value >>> 24) & 255}.${(value >>> 16) & 255}.${(value >>> 8) & 255}.${value & 255}`;
}

export function assertDoorbellUrl(
  value: string | null | undefined,
  allowLoopback = allowLoopbackDoorbell(),
): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new HubError("invalid", "The doorbell URL is not valid.");
  }
  if (url.username || url.password) {
    throw new HubError("invalid", "The doorbell URL cannot carry a secret.");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (allowLoopback && loopback && (url.protocol === "http:" || url.protocol === "https:")) return url.toString();
  if (url.protocol !== "https:" || isBlockedDoorbellHost(host)) {
    throw new HubError("invalid", "The doorbell URL must be a public https address.");
  }
  return url.toString();
}

export function isBlockedDoorbellHost(host: string): boolean {
  const name = normaliseHost(host);
  if (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name.endsWith(".local") ||
    name.endsWith(".internal") ||
    name === "::1" ||
    name === "::" ||
    name === "0.0.0.0"
  ) {
    return true;
  }
  if (name.includes(":")) {
    const head = Number.parseInt(name.split(":")[0] || "0", 16);
    if (Number.isNaN(head)) return false;
    if (head >= 0xfc00 && head <= 0xfdff) return true;
    if (head >= 0xfe80 && head <= 0xfebf) return true;
    return head >= 0xff00;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (!v4) return false;
  const a = Number(v4[1]);
  const b = Number(v4[2]);
  if (a > 255 || b > 255 || Number(v4[3]) > 255 || Number(v4[4]) > 255) return true;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return a === 100 && b >= 64 && b <= 127;
}

export function assertSeatName(seat: string): void {
  if (!SEAT_NAME.test(seat)) {
    throw new HubError(
      "invalid",
      "Seat names are lowercase letters, digits, and hyphens, and they start with a letter.",
    );
  }
}

export function isStudioId(value: string): boolean {
  return STUDIO_ID.test(value) && !RESERVED_STUDIOS.has(value);
}

export function assertStudioId(value: string): string {
  const id = value.trim().toLowerCase();
  if (!isStudioId(id)) {
    throw new HubError(
      "invalid",
      "Studio ids are lowercase letters, digits, and hyphens, start with a letter or digit, and are at most 32 characters.",
    );
  }
  return id;
}

export function isStudio(value: string): value is Studio {
  return isStudioId(value);
}

export function sameParty(a: Party, b: Party): boolean {
  return a.studio === b.studio && a.seat === b.seat;
}

export function assertCanManage(principal: Principal): Studio {
  if (principal.kind === "account") return principal.studio;
  if (principal.kind === "seat" && principal.manager) return principal.studio;
  throw new HubError("forbidden", "Only the account key or a manager seat can change seats.");
}

export function actingSeat(principal: Principal, requested: string | undefined, seats: SeatRecord[]): Party {
  if (principal.kind === "temp") {
    if (requested && requested !== principal.seat) {
      throw new HubError("forbidden", "A temporary seat can only act as itself.");
    }
    return { studio: "temp", seat: principal.seat };
  }
  if (principal.kind === "seat") {
    if (requested && requested !== principal.seat) {
      throw new HubError("forbidden", "This key can only act as its own seat.");
    }
    return { studio: principal.studio, seat: principal.seat };
  }
  if (!requested) {
    throw new HubError("invalid", "Say which seat is acting. The account key is not itself a seat.");
  }
  assertSeatName(requested);
  const known = seats.some((seat) => seat.studio === principal.studio && seat.seat === requested);
  if (!known) {
    throw new HubError("forbidden", "That seat is not authorised on this account.");
  }
  return { studio: principal.studio, seat: requested };
}

export function assertCanAddress(
  from: Party,
  to: Party,
  seats: SeatRecord[],
  temp: TempSeat | null,
  studios: readonly string[],
): void {
  if (sameParty(from, to)) {
    throw new HubError("invalid", "Choose a different seat to receive this message.");
  }
  if (from.studio === "temp") {
    if (!temp || temp.id !== from.seat) {
      throw new HubError("not_found", "That temporary address is not open.");
    }
    if (temp.status !== "active") {
      throw new HubError("closed", "That temporary address is closed.");
    }
    if (!sameParty(to, temp.inviter)) {
      throw new HubError("forbidden", "A temporary seat can only message the seat that invited it.");
    }
    return;
  }
  if (to.studio === "temp") {
    if (!temp || temp.id !== to.seat) {
      throw new HubError("not_found", "That temporary address is not open.");
    }
    if (temp.status === "pending") {
      throw new HubError("invalid", "That temporary address has not signed in yet.");
    }
    if (temp.status === "closed") {
      throw new HubError("closed", "That temporary address is closed.");
    }
    if (!sameParty(from, temp.inviter)) {
      throw new HubError("forbidden", "Only the inviting seat can message this temporary address.");
    }
    return;
  }
  if (!isStudioId(to.studio) || !studios.includes(to.studio)) {
    throw new HubError("forbidden", "That account is not part of this hub.");
  }
  const allowed = seats.some((seat) => seat.studio === to.studio && seat.seat === to.seat);
  if (!allowed) {
    throw new HubError("forbidden", "That seat is not authorised.");
  }
}
