export type Studio = string;

export const INTENTS = ["ask", "offer", "file", "escalate"] as const;
export type Intent = (typeof INTENTS)[number];

export interface Party {
  studio: string;
  seat: string;
}

export interface ArtifactRef {
  id: string;
  url: string;
  bytes: number;
  content_type: string;
  sha256?: string;
}

export interface HubMessage {
  id: string;
  from: Party;
  to: Party;
  intent: Intent;
  summary: string;
  body?: string;
  artifact_ref: ArtifactRef | null;
  needs_human: boolean;
  created_at: string;
  acked_at: string | null;
}

export interface StudioRecord {
  id: string;
  keyHash: string;
  previousKeyHash?: string | null;
  label?: string | null;
  createdAt: string;
  disabledAt?: string | null;
  disabled?: boolean;
}

export interface PublicStudio {
  id: string;
  label: string | null;
  created_at: string;
  disabled: boolean;
  disabled_at: string | null;
  previous_key_set: boolean;
}

export interface SeatRecord {
  studio: Studio;
  seat: string;
  manager: boolean;
  keyHash: string;
  doorbellUrl: string | null;
  doorbellSecret: string | null;
  createdAt: string;
}

export type TempStatus = "pending" | "active" | "closed";

export interface TempSeat {
  id: string;
  status: TempStatus;
  inviter: { studio: Studio; seat: string };
  inviteTokenHash: string | null;
  tokenHash: string | null;
  doorbellUrl: string | null;
  doorbellSecret: string | null;
  createdAt: string;
  signInBy: string;
  lastActiveAt: string;
  closedAt: string | null;
}

export interface ArtifactRecord {
  id: string;
  uploader: Party;
  bytes: number;
  contentType: string;
  sha256: string;
  createdAt: string;
}

export type DoorbellStatus = "sent" | "skipped" | "failed" | "none";

export interface AuditRecord {
  id: string;
  at: string;
  studio: string;
  seat: string;
  messageId?: string;
  tempSeatId?: string;
  intent?: string;
  artifactId?: string;
  doorbell: DoorbellStatus;
}

export type Principal =
  | { kind: "account"; studio: Studio }
  | { kind: "seat"; studio: Studio; seat: string; manager: boolean }
  | { kind: "temp"; seat: string; inviter: { studio: Studio; seat: string }; closed: boolean };

export interface OAuthClientRecord {
  clientId: string;
  redirectUris: string[];
  createdAt: string;
}

export interface OAuthCodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  seatKeySeal: string;
  expiresAt: string;
}

export interface ErrorReport {
  id: string;
  at: string;
  code: string;
  message: string;
  method: string;
  route: string;
  fingerprint: string;
  detail: string;
}

export interface PublicSeat {
  studio: Studio;
  seat: string;
  manager: boolean;
  doorbell_url: string | null;
  doorbell_secret_set: boolean;
  created_at: string;
}

export interface PublicInvite {
  id: string;
  status: TempStatus;
  inviter: { studio: string; seat: string };
  created_at: string;
  sign_in_by: string;
  last_active_at: string;
}
