import type { Config, DoorbellTarget } from "./config";
import { adminKeyMatches } from "./config";
import { doorbellPayload, type DoorbellPoster } from "./doorbell";
import { assertRedirectUris, codeTtlMs, OAuthGrantError, openSecret, pkceMatches, sealSecret } from "./oauth";
import { HubError } from "./errors";
import { hashKey, newId, randomToken, sha256Hex, signArtifact, tokenEquals, verifyArtifact } from "./ids";
import { sharedSweep } from "./budget";
import { assertArtifactSize, assertBody, assertContentType, assertSummary } from "./limits";
import { assertCanAddress, assertCanManage, assertDoorbellUrl, assertSeatName, assertStudioId, actingSeat } from "./policy";
import { assertNoPhi } from "./phi";
import { Store } from "./store";
import type {
  ArtifactRef,
  AuditRecord,
  DoorbellStatus,
  HubMessage,
  Intent,
  Party,
  ErrorReport,
  Principal,
  PublicInvite,
  PublicSeat,
  PublicStudio,
  SeatRecord,
  Studio,
  StudioRecord,
  TempSeat,
} from "./types";
import { INTENTS } from "./types";

export type Clock = () => Date;

export interface SendInput {
  fromSeat?: string;
  to: Party;
  intent: string;
  summary: string;
  body?: string;
  needsHuman?: boolean;
  artifactId?: string;
}

export interface ArtifactInput {
  fromSeat?: string;
  contentType: string;
  bytes: Buffer;
}

const ARTIFACT_URL_TTL_MS = 15 * 60 * 1000;
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

export class Hub {
  constructor(
    private readonly store: Store,
    private readonly config: Config,
    private readonly doorbell: DoorbellPoster,
    private readonly clock: Clock = () => new Date(),
    private readonly origin = "http://localhost",
  ) {}

  withOrigin(origin: string): Hub {
    return new Hub(this.store, this.config, this.doorbell, this.clock, origin);
  }

  now(): Date {
    return this.clock();
  }

  private assertWritesOpen(): void {
    if (this.config.killSwitch) {
      throw new HubError("kill_switch", "The hub is refusing new messages and uploads.");
    }
  }

  isAdminToken(token: string | null): boolean {
    return Boolean(token && adminKeyMatches(this.config, token));
  }

  assertAdmin(token: string | null): void {
    if (!this.isAdminToken(token)) {
      throw new HubError("unauthorized", "The hub admin key is required.");
    }
  }

  async authenticate(token: string | null): Promise<Principal> {
    await this.sweep();
    if (!token) throw new HubError("unauthorized", "A bearer token is required.");
    const account = await this.studioForToken(token);
    if (account) return { kind: "account", studio: account };
    const hash = sha256Hex(token);
    const seat = await this.store.findSeatByTokenHash(hash);
    if (seat) {
      await this.requireActiveStudio(seat.studio);
      return { kind: "seat", studio: seat.studio, seat: seat.seat, manager: seat.manager };
    }
    const tempId = await this.store.tempIdForTokenHash(hash);
    if (!tempId) throw new HubError("unauthorized", "That token is not recognised.");
    const temp = await this.store.getTemp(tempId);
    if (!temp) throw new HubError("unauthorized", "That token is not recognised.");
    if (temp.status !== "active" || temp.closedAt || this.idleExpired(temp)) {
      if (temp.status !== "closed") await this.closeTemp(temp, this.iso());
      throw new HubError("closed", "That temporary address has closed.");
    }
    if (temp.tokenHash !== hash) throw new HubError("unauthorized", "That token is not recognised.");
    return { kind: "temp", seat: temp.id, inviter: temp.inviter, closed: false };
  }

  async send(principal: Principal, input: SendInput): Promise<{ message: HubMessage; doorbell: DoorbellStatus }> {
    this.assertWritesOpen();
    await this.sweep();
    assertNoPhi(input);
    if (!(INTENTS as readonly string[]).includes(input.intent)) {
      throw new HubError("invalid", "Intent must be ask, offer, file, or escalate.");
    }
    assertSummary(input.summary);
    assertBody(input.body);
    const seats = await this.store.listSeats();
    const from = actingSeat(principal, input.fromSeat, seats);
    const temp = await this.tempForParty(from, input.to);
    assertCanAddress(from, input.to, seats, temp, await this.activeStudioIds());
    if (principal.kind === "temp") await this.touchTemp(principal.seat);

    let artifact: ArtifactRef | null = null;
    if (input.artifactId) {
      artifact = await this.artifactRefFor(principal, from, input.artifactId);
    }

    const message: HubMessage = {
      id: newId("msg"),
      from,
      to: { studio: input.to.studio, seat: input.to.seat },
      intent: input.intent as Intent,
      summary: input.summary,
      ...(input.body ? { body: input.body } : {}),
      artifact_ref: artifact,
      needs_human: Boolean(input.needsHuman),
      created_at: this.iso(),
      acked_at: null,
    };
    await this.store.putMessage(message);
    const doorbell = await this.wake(message);
    await this.audit({
      studio: from.studio,
      seat: from.seat,
      messageId: message.id,
      intent: message.intent,
      artifactId: artifact?.id,
      doorbell,
    });
    return { message, doorbell };
  }

  async inbox(principal: Principal, fromSeat: string | undefined, acked: "unacked" | "acked" | "all" = "unacked"): Promise<HubMessage[]> {
    const swept = await this.sweep();
    const messages = swept ?? (await this.store.listMessages()).filter((message) => message.created_at >= this.retentionCutoff());
    const who = await this.acting(principal, fromSeat);
    if (principal.kind === "temp") await this.touchTemp(principal.seat);
    return messages.filter((message) => {
      if (message.to.studio !== who.studio || message.to.seat !== who.seat) return false;
      if (acked === "unacked") return message.acked_at === null;
      if (acked === "acked") return message.acked_at !== null;
      return true;
    });
  }

  async ack(principal: Principal, id: string, fromSeat?: string): Promise<HubMessage> {
    await this.sweep();
    const who = await this.acting(principal, fromSeat);
    const message = await this.store.getMessage(id);
    if (!message || message.to.studio !== who.studio || message.to.seat !== who.seat) {
      throw new HubError("not_found", "No message with that id is waiting for this seat.");
    }
    if (!message.acked_at) {
      message.acked_at = this.iso();
      await this.store.putMessage(message);
    }
    if (principal.kind === "temp") await this.touchTemp(principal.seat);
    return message;
  }

  async putArtifact(principal: Principal, input: ArtifactInput): Promise<ArtifactRef> {
    this.assertWritesOpen();
    await this.sweep();
    assertArtifactSize(input.bytes.byteLength);
    const contentType = assertContentType(input.contentType);
    const who = await this.acting(principal, input.fromSeat);
    if (principal.kind === "temp" && (await this.requireActiveTemp(principal.seat)).status !== "active") {
      throw new HubError("closed", "That temporary address is closed.");
    }
    const id = newId("art");
    const record = {
      id,
      uploader: who,
      bytes: input.bytes.byteLength,
      contentType,
      sha256: sha256Hex(input.bytes),
      createdAt: this.iso(),
    };
    await this.store.putArtifact(record, input.bytes);
    if (principal.kind === "temp") await this.touchTemp(principal.seat);
    await this.audit({ studio: who.studio, seat: who.seat, artifactId: id, doorbell: "none" });
    return this.refFor(record.id, record.bytes, record.contentType, record.sha256, who.studio);
  }

  async getArtifact(principal: Principal, id: string, fromSeat?: string): Promise<ArtifactRef> {
    await this.sweep();
    const who = await this.acting(principal, fromSeat);
    const record = await this.readableArtifact(who, id);
    if (principal.kind === "temp") await this.touchTemp(principal.seat);
    return this.refFor(record.id, record.bytes, record.contentType, record.sha256, who.studio);
  }

  async readSignedArtifact(id: string, studio: string, exp: number, sig: string): Promise<{ bytes: Buffer; contentType: string }> {
    if (!verifyArtifact(this.config.signingSecret, id, studio, exp, sig)) {
      throw new HubError("forbidden", "That artefact link is not valid.");
    }
    if (exp < this.now().getTime()) {
      throw new HubError("forbidden", "That artefact link has expired.");
    }
    const record = await this.store.getArtifact(id);
    const bytes = await this.store.getArtifactBytes(id);
    if (!record || !bytes) throw new HubError("not_found", "That artefact is not available.");
    return { bytes, contentType: record.contentType };
  }

  async invite(principal: Principal, fromSeat?: string): Promise<{ address: Party; token: string; expires_at: string }> {
    this.assertWritesOpen();
    await this.sweep();
    if (principal.kind === "temp") {
      throw new HubError("forbidden", "A temporary seat cannot invite another one.");
    }
    const who = await this.acting(principal, fromSeat);
    const token = randomToken();
    const created = this.now();
    const signInBy = new Date(created.getTime() + this.config.inviteTtlHours * 60 * 60 * 1000);
    const temp: TempSeat = {
      id: newId("tmp"),
      status: "pending",
      inviter: { studio: who.studio as Studio, seat: who.seat },
      inviteTokenHash: sha256Hex(token),
      tokenHash: null,
      doorbellUrl: null,
      doorbellSecret: null,
      createdAt: created.toISOString(),
      signInBy: signInBy.toISOString(),
      lastActiveAt: created.toISOString(),
      closedAt: null,
    };
    await this.store.putTemp(temp);
    await this.audit({
      studio: who.studio,
      seat: who.seat,
      tempSeatId: temp.id,
      intent: "invite",
      doorbell: "none",
    });
    return {
      address: { studio: "temp", seat: temp.id },
      token,
      expires_at: temp.signInBy,
    };
  }

  async signIn(
    token: string,
    doorbell?: DoorbellTarget,
  ): Promise<{ token: string; address: Party; inviter: Party; message: HubMessage; doorbell: DoorbellStatus }> {
    this.assertWritesOpen();
    await this.sweep();
    if (!token) throw new HubError("unauthorized", "The one-time invite token is required.");
    const id = await this.store.tempIdForInviteHash(sha256Hex(token));
    const temp = id ? await this.store.getTemp(id) : null;
    if (!temp || !temp.inviteTokenHash || !tokenEquals(temp.inviteTokenHash, token)) {
      throw new HubError("unauthorized", "That invite token is not valid.");
    }
    if (temp.status !== "pending" || temp.signInBy < this.iso()) {
      if (temp.status !== "closed") await this.closeTemp(temp, this.iso());
      throw new HubError("closed", "That invite has expired.");
    }
    const session = randomToken();
    temp.status = "active";
    temp.inviteTokenHash = null;
    temp.tokenHash = sha256Hex(session);
    temp.doorbellUrl = this.doorbellUrl(doorbell?.url);
    temp.doorbellSecret = doorbell?.secret?.trim() || null;
    temp.lastActiveAt = this.iso();
    await this.store.putTemp(temp);

    const from = { studio: "temp", seat: temp.id };
    const message: HubMessage = {
      id: newId("msg"),
      from,
      to: temp.inviter,
      intent: "offer",
      summary: `Temporary address temp/${temp.id} is open.`,
      artifact_ref: null,
      needs_human: false,
      created_at: this.iso(),
      acked_at: null,
    };
    await this.store.putMessage(message);
    const doorbellStatus = await this.wake(message);
    await this.audit({
      studio: "temp",
      seat: temp.id,
      messageId: message.id,
      tempSeatId: temp.id,
      intent: "sign_in",
      doorbell: doorbellStatus,
    });
    return {
      token: session,
      address: from,
      inviter: temp.inviter,
      message,
      doorbell: doorbellStatus,
    };
  }

  async close(principal: Principal, tempSeatId: string, fromSeat?: string): Promise<{ seat: string; status: "closed" }> {
    await this.sweep();
    const temp = await this.store.getTemp(tempSeatId);
    if (!temp) throw new HubError("not_found", "That temporary address is not open.");
    if (principal.kind === "temp") {
      if (principal.seat !== temp.id) throw new HubError("forbidden", "A temporary seat can only close itself.");
    } else {
      const who = await this.acting(principal, fromSeat);
      if (who.studio !== temp.inviter.studio || who.seat !== temp.inviter.seat) {
        throw new HubError("forbidden", "Only the inviting seat can close this address.");
      }
    }
    if (temp.status !== "closed") await this.closeTemp(temp, this.iso());
    return { seat: temp.id, status: "closed" };
  }

  async listErrors(principal: Principal): Promise<ErrorReport[]> {
    assertCanManage(principal);
    return this.recentErrors();
  }

  async listErrorsForAdmin(token: string | null): Promise<ErrorReport[]> {
    this.assertAdmin(token);
    return this.recentErrors();
  }

  async listAudit(principal: Principal): Promise<AuditRecord[]> {
    const studio = assertCanManage(principal);
    const rows = await this.store.listAudit();
    return rows.filter((row) => row.studio === studio).slice(0, 50);
  }

  async listAuditForAdmin(token: string | null): Promise<AuditRecord[]> {
    this.assertAdmin(token);
    return (await this.store.listAudit()).slice(0, 50);
  }

  async listInvites(principal: Principal): Promise<PublicInvite[]> {
    const studio = assertCanManage(principal);
    const temps = await this.store.listTemps();
    return temps
      .filter((temp) => temp.inviter.studio === studio && temp.status !== "closed")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(publicInvite);
  }

  async listStudios(token: string | null): Promise<PublicStudio[]> {
    this.assertAdmin(token);
    const studios = await this.store.listStudios();
    return studios.map(publicStudio);
  }

  async createStudio(
    token: string | null,
    input: { id: string; label?: string | null },
  ): Promise<{ studio: PublicStudio; token: string }> {
    this.assertAdmin(token);
    this.assertWritesOpen();
    const id = assertStudioId(input.id);
    const existing = await this.store.getStudio(id);
    if (existing) throw new HubError("invalid", "That studio is already stored.");
    const minted = randomToken();
    const record: StudioRecord = {
      id,
      keyHash: hashKey(minted),
      previousKeyHash: null,
      label: clean(input.label),
      createdAt: this.iso(),
      disabled: false,
      disabledAt: null,
    };
    await this.store.putStudio(record);
    await this.audit({ studio: id, seat: "admin", intent: "create_studio", doorbell: "none" });
    return { studio: publicStudio(record), token: minted };
  }

  async updateStudio(
    token: string | null,
    studio: string,
    input: { label?: string | null; disabled?: boolean },
  ): Promise<PublicStudio> {
    this.assertAdmin(token);
    this.assertWritesOpen();
    const id = assertStudioId(studio);
    const record = await this.store.getStudio(id);
    if (!record) throw new HubError("not_found", "That studio is not stored.");
    if (input.label !== undefined) record.label = clean(input.label);
    if (input.disabled === true) {
      record.disabled = true;
      record.disabledAt = record.disabledAt ?? this.iso();
    }
    if (input.disabled === false) {
      record.disabled = false;
      record.disabledAt = null;
    }
    await this.store.putStudio(record);
    await this.audit({
      studio: id,
      seat: "admin",
      intent: input.disabled === true ? "disable_studio" : input.disabled === false ? "enable_studio" : "update_studio",
      doorbell: "none",
    });
    return publicStudio(record);
  }

  async rotateStudioKey(token: string | null, studio: string): Promise<{ studio: PublicStudio; token: string }> {
    this.assertAdmin(token);
    this.assertWritesOpen();
    const id = assertStudioId(studio);
    const record = await this.store.getStudio(id);
    if (!record) throw new HubError("not_found", "That studio is not stored.");
    const minted = randomToken();
    record.previousKeyHash = record.keyHash;
    record.keyHash = hashKey(minted);
    await this.store.putStudio(record);
    await this.audit({ studio: id, seat: "admin", intent: "rotate_studio_key", doorbell: "none" });
    return { studio: publicStudio(record), token: minted };
  }

  async recordFailure(input: Omit<ErrorReport, "id" | "at">): Promise<void> {
    await this.store.putError({ id: newId("err"), at: this.iso(), ...input });
  }

  async listSeats(principal: Principal): Promise<PublicSeat[]> {
    const studio = assertCanManage(principal);
    const seats = await this.store.listSeats(studio);
    return seats.map(publicSeat);
  }

  async addSeat(
    principal: Principal,
    input: { seat: string; manager?: boolean; doorbellUrl?: string | null; doorbellSecret?: string | null },
  ): Promise<{ seat: PublicSeat; token: string }> {
    this.assertWritesOpen();
    const studio = assertCanManage(principal);
    await this.requireActiveStudio(studio);
    assertSeatName(input.seat);
    assertNoPhi(input);
    const existing = await this.store.getSeat(studio, input.seat);
    if (existing) throw new HubError("invalid", "That seat is already authorised.");
    const token = randomToken();
    const record: SeatRecord = {
      studio,
      seat: input.seat,
      manager: Boolean(input.manager),
      keyHash: sha256Hex(token),
      doorbellUrl: this.doorbellUrl(input.doorbellUrl),
      doorbellSecret: clean(input.doorbellSecret),
      createdAt: this.iso(),
    };
    await this.store.putSeat(record);
    await this.audit({ studio, seat: input.seat, intent: "add_seat", doorbell: "none" });
    return { seat: publicSeat(record), token };
  }

  async updateSeat(
    principal: Principal,
    seat: string,
    input: { manager?: boolean; doorbellUrl?: string | null; doorbellSecret?: string | null; clearDoorbellSecret?: boolean },
  ): Promise<PublicSeat> {
    this.assertWritesOpen();
    const studio = assertCanManage(principal);
    assertSeatName(seat);
    const record = await this.store.getSeat(studio, seat);
    if (!record) throw new HubError("not_found", "That seat is not authorised.");
    if (input.manager !== undefined) record.manager = input.manager;
    if (input.doorbellUrl !== undefined) record.doorbellUrl = this.doorbellUrl(input.doorbellUrl);
    if (input.clearDoorbellSecret) record.doorbellSecret = null;
    if (input.doorbellSecret) record.doorbellSecret = input.doorbellSecret.trim();
    await this.store.putSeat(record);
    return publicSeat(record);
  }

  async removeSeat(principal: Principal, seat: string): Promise<void> {
    this.assertWritesOpen();
    const studio = assertCanManage(principal);
    const record = await this.store.getSeat(studio, seat);
    if (!record) throw new HubError("not_found", "That seat is not authorised.");
    await this.store.deleteSeat(studio, seat);
  }

  async rotateSeat(principal: Principal, seat: string): Promise<{ token: string }> {
    this.assertWritesOpen();
    const studio = assertCanManage(principal);
    const record = await this.store.getSeat(studio, seat);
    if (!record) throw new HubError("not_found", "That seat is not authorised.");
    const token = randomToken();
    record.keyHash = sha256Hex(token);
    await this.store.putSeat(record);
    return { token };
  }

  async registerDoorbell(
    principal: Principal,
    input: { doorbellUrl?: string | null; doorbellSecret?: string | null; clearDoorbellSecret?: boolean },
  ): Promise<PublicSeat | { doorbell_url: string | null; doorbell_secret_set: boolean }> {
    this.assertWritesOpen();
    const url = input.doorbellUrl === undefined ? undefined : this.doorbellUrl(input.doorbellUrl);
    if (principal.kind === "seat") {
      const record = await this.store.getSeat(principal.studio, principal.seat);
      if (!record) throw new HubError("not_found", "That seat is not authorised.");
      if (url !== undefined) record.doorbellUrl = url;
      if (input.clearDoorbellSecret) record.doorbellSecret = null;
      if (input.doorbellSecret) record.doorbellSecret = input.doorbellSecret.trim();
      await this.store.putSeat(record);
      return publicSeat(record);
    }
    if (principal.kind === "temp") {
      const temp = await this.store.getTemp(principal.seat);
      if (!temp || temp.status !== "active") throw new HubError("closed", "That temporary address is closed.");
      if (url !== undefined) temp.doorbellUrl = url;
      if (input.clearDoorbellSecret) temp.doorbellSecret = null;
      if (input.doorbellSecret) temp.doorbellSecret = input.doorbellSecret.trim();
      await this.store.putTemp(temp);
      return { doorbell_url: temp.doorbellUrl, doorbell_secret_set: Boolean(temp.doorbellSecret) };
    }
    throw new HubError("forbidden", "A seat registers its own doorbell.");
  }

  async oauthClientAllows(clientId: string, redirectUri: string): Promise<boolean> {
    const client = await this.store.getOAuthClient(clientId);
    return Boolean(client && client.redirectUris.includes(redirectUri));
  }

  async registerOAuthClient(redirectUris: unknown): Promise<{
    client_id: string;
    redirect_uris: string[];
    grant_types: string[];
    response_types: string[];
    token_endpoint_auth_method: string;
    client_id_issued_at: number;
  }> {
    const uris = assertRedirectUris(redirectUris);
    const clientId = randomToken();
    await this.store.putOAuthClient({ clientId, redirectUris: uris, createdAt: this.iso() });
    return {
      client_id: clientId,
      redirect_uris: uris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      client_id_issued_at: Math.floor(this.now().getTime() / 1000),
    };
  }

  async beginSeatLogin(input: {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    seatKey: string;
  }): Promise<string> {
    if (!input.state.trim()) throw new HubError("invalid", "state is required.");
    if (input.codeChallengeMethod !== "S256" || !input.codeChallenge) {
      throw new HubError("invalid", "PKCE S256 is required.");
    }
    const client = await this.store.getOAuthClient(input.clientId);
    if (!client || !client.redirectUris.includes(input.redirectUri)) {
      throw new HubError("invalid", "This sign-in link is not valid.");
    }
    const seatKey = input.seatKey.trim();
    if (!seatKey || seatKey.length > 200) throw new HubError("unauthorized", "That seat key was not recognised.");
    let principal: Principal;
    try {
      principal = await this.authenticate(seatKey);
    } catch (error) {
      if (error instanceof HubError && error.code === "unauthorized") {
        throw new HubError("unauthorized", "That seat key was not recognised.");
      }
      throw error;
    }
    if (principal.kind === "account") {
      throw new HubError("forbidden", "Use the seat key shown when the seat was added.");
    }
    if (principal.kind !== "seat") {
      throw new HubError("forbidden", "This page is for a permanent seat key.");
    }
    const code = randomToken();
    await this.store.putOAuthCode(sha256Hex(code), {
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      seatKeySeal: sealSecret(this.config.signingSecret, seatKey),
      expiresAt: new Date(this.now().getTime() + codeTtlMs()).toISOString(),
    });
    const target = new URL(input.redirectUri);
    target.searchParams.set("code", code);
    target.searchParams.set("state", input.state);
    return target.toString();
  }

  async exchangeSeatLogin(input: { code: string; clientId: string; redirectUri: string; verifier: string }): Promise<string> {
    const code = input.code.trim();
    if (!code) throw new OAuthGrantError("invalid_grant");
    const record = await this.store.takeOAuthCode(sha256Hex(code));
    if (!record || record.expiresAt < this.iso()) throw new OAuthGrantError("invalid_grant");
    if (record.clientId !== input.clientId || record.redirectUri !== input.redirectUri) {
      throw new OAuthGrantError("invalid_grant");
    }
    if (!pkceMatches(record.codeChallenge, input.verifier)) throw new OAuthGrantError("invalid_grant");
    try {
      return openSecret(this.config.signingSecret, record.seatKeySeal);
    } catch {
      throw new OAuthGrantError("invalid_grant");
    }
  }

  private doorbellUrl(value: string | null | undefined): string | null {
    return assertDoorbellUrl(value, this.config.allowLoopbackDoorbell);
  }

  private async studioForToken(token: string): Promise<string | null> {
    const studios = await this.store.listStudios();
    for (const studio of studios) {
      if (studio.disabled) continue;
      if (tokenEquals(studio.keyHash, token)) return studio.id;
      if (studio.previousKeyHash && tokenEquals(studio.previousKeyHash, token)) return studio.id;
    }
    return null;
  }

  private async requireActiveStudio(studio: string): Promise<StudioRecord> {
    const record = await this.store.getStudio(studio);
    if (!record || record.disabled) {
      throw new HubError("unauthorized", "That token is not recognised.");
    }
    return record;
  }

  private async activeStudioIds(): Promise<string[]> {
    return (await this.store.listStudios()).filter((studio) => !studio.disabled).map((studio) => studio.id);
  }

  private async recentErrors(): Promise<ErrorReport[]> {
    const reports = await this.store.listErrors();
    reports.sort((a, b) => b.at.localeCompare(a.at));
    return reports.slice(0, 20);
  }

  private async wake(message: HubMessage): Promise<Exclude<DoorbellStatus, "none">> {
    const target = await this.destinationDoorbell(message.to);
    return this.doorbell.post(target.url ?? "", target.secret, doorbellPayload(message));
  }

  private async destinationDoorbell(to: Party): Promise<DoorbellTarget> {
    if (to.studio === "temp") {
      const temp = await this.store.getTemp(to.seat);
      return { url: temp?.doorbellUrl ?? undefined, secret: temp?.doorbellSecret ?? undefined };
    }
    const seat = await this.store.getSeat(to.studio, to.seat);
    if (seat?.doorbellUrl) return { url: seat.doorbellUrl, secret: seat.doorbellSecret ?? undefined };
    return this.config.doorbellFallback(to.studio, to.seat);
  }

  private async artifactRefFor(principal: Principal, who: Party, id: string): Promise<ArtifactRef> {
    const record = await this.readableArtifact(who, id);
    if (!record) throw new HubError("not_found", "That artefact is not available.");
    if (principal.kind === "temp" && record.uploader.studio === "temp" && record.uploader.seat !== principal.seat) {
      throw new HubError("not_found", "That artefact is not available.");
    }
    return this.refFor(record.id, record.bytes, record.contentType, record.sha256, who.studio);
  }

  private async readableArtifact(who: Party, id: string) {
    const record = await this.store.getArtifact(id);
    if (!record) throw new HubError("not_found", "That artefact is not available.");
    if (sameUploader(record.uploader, who)) return record;
    const messages = await this.store.listMessages();
    const shared = messages.some(
      (message) =>
        message.artifact_ref?.id === id &&
        (sameUploader(message.from, who) || sameUploader(message.to, who)),
    );
    if (!shared) throw new HubError("not_found", "That artefact is not available.");
    return record;
  }

  private refFor(id: string, bytes: number, contentType: string, sha256: string, studio: string): ArtifactRef {
    const exp = this.now().getTime() + ARTIFACT_URL_TTL_MS;
    const path = signArtifact(this.config.signingSecret, id, studio, exp);
    return {
      id,
      url: new URL(path, this.origin).toString(),
      bytes,
      content_type: contentType,
      sha256,
    };
  }

  private async tempForParty(from: Party, to: Party): Promise<TempSeat | null> {
    const id = from.studio === "temp" ? from.seat : to.studio === "temp" ? to.seat : null;
    if (!id) return null;
    return this.store.getTemp(id);
  }

  private async requireActiveTemp(id: string): Promise<TempSeat> {
    const temp = await this.store.getTemp(id);
    if (!temp || temp.status === "closed" || temp.closedAt) {
      throw new HubError("closed", "That temporary address is closed.");
    }
    return temp;
  }

  private idleExpired(temp: TempSeat): boolean {
    if (temp.status !== "active") return false;
    const idleMs = this.config.tempIdleDays * 24 * 60 * 60 * 1000;
    return this.now().getTime() - Date.parse(temp.lastActiveAt) > idleMs;
  }

  private async touchTemp(id: string): Promise<void> {
    const temp = await this.store.getTemp(id);
    if (!temp || temp.status !== "active") return;
    temp.lastActiveAt = this.iso();
    await this.store.putTemp(temp);
  }

  private async closeTemp(temp: TempSeat, at: string): Promise<void> {
    temp.status = "closed";
    temp.closedAt = at;
    await this.store.putTemp(temp);
  }

  private async acting(principal: Principal, fromSeat: string | undefined): Promise<Party> {
    if (principal.kind === "account") {
      return actingSeat(principal, fromSeat, await this.store.listSeats());
    }
    return actingSeat(principal, fromSeat, []);
  }

  private retentionCutoff(): string {
    return new Date(this.now().getTime() - this.config.retentionDays * 24 * 60 * 60 * 1000).toISOString();
  }

  private sweep(): Promise<HubMessage[] | null> {
    return sharedSweep(() => this.runSweep());
  }

  private async runSweep(): Promise<HubMessage[] | null> {
    const last = await this.store.getSweepStamp();
    if (last && this.now().getTime() - Date.parse(last) < SWEEP_INTERVAL_MS) return null;
    const messages = await this.store.expireOlderThan(this.retentionCutoff());
    await this.store.deleteExpiredOAuthCodes(this.iso());
    const temps = await this.store.listTemps();
    for (const temp of temps) {
      if (temp.status === "closed") continue;
      const pendingExpired = temp.status === "pending" && temp.signInBy < this.iso();
      if (pendingExpired || this.idleExpired(temp)) {
        await this.closeTemp(temp, this.iso());
      }
    }
    await this.store.putSweepStamp(this.iso());
    return messages;
  }

  private async audit(partial: Omit<AuditRecord, "id" | "at">): Promise<void> {
    await this.store.putAudit({ id: newId("aud"), at: this.iso(), ...partial });
  }

  private iso(): string {
    return this.now().toISOString();
  }
}

function publicStudio(studio: StudioRecord): PublicStudio {
  return {
    id: studio.id,
    label: studio.label ?? null,
    created_at: studio.createdAt,
    disabled: Boolean(studio.disabled),
    disabled_at: studio.disabledAt ?? null,
    previous_key_set: Boolean(studio.previousKeyHash),
  };
}

function publicInvite(temp: TempSeat): PublicInvite {
  return {
    id: temp.id,
    status: temp.status,
    inviter: temp.inviter,
    created_at: temp.createdAt,
    sign_in_by: temp.signInBy,
    last_active_at: temp.lastActiveAt,
  };
}

function publicSeat(seat: SeatRecord): PublicSeat {
  return {
    studio: seat.studio,
    seat: seat.seat,
    manager: seat.manager,
    doorbell_url: seat.doorbellUrl,
    doorbell_secret_set: Boolean(seat.doorbellSecret),
    created_at: seat.createdAt,
  };
}

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function sameUploader(a: Party, b: Party): boolean {
  return a.studio === b.studio && a.seat === b.seat;
}
