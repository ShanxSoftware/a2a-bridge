import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { HubError } from "./errors";

const CODE_TTL_MS = 10 * 60 * 1000;

export class OAuthGrantError extends Error {
  readonly oauthError: string;

  constructor(oauthError: string) {
    super(oauthError);
    this.name = "OAuthGrantError";
    this.oauthError = oauthError;
  }
}

export function codeTtlMs(): number {
  return CODE_TTL_MS;
}

export function pkceS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function pkceMatches(challenge: string, verifier: string): boolean {
  if (verifier.length < 43 || verifier.length > 128) return false;
  const actual = pkceS256(verifier);
  const left = Buffer.from(challenge);
  const right = Buffer.from(actual);
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function sealSecret(secret: string, plaintext: string): string {
  const key = createHash("sha256").update(secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64url");
}

export function openSecret(secret: string, sealed: string): string {
  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 12 + 16 + 1) throw new OAuthGrantError("invalid_grant");
  const key = createHash("sha256").update(secret).digest();
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function assertRedirectUris(values: unknown): string[] {
  if (!Array.isArray(values) || values.length === 0 || values.length > 8) {
    throw new HubError("invalid", "redirect_uris must list one or more callback URLs.");
  }
  return values.map((value) => {
    if (typeof value !== "string" || value.length > 500) {
      throw new HubError("invalid", "A redirect URI must be a URL.");
    }
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new HubError("invalid", "A redirect URI must be a URL.");
    }
    if (url.username || url.password || url.hash) {
      throw new HubError("invalid", "A redirect URI cannot carry a secret or a fragment.");
    }
    const host = url.hostname.toLowerCase();
    const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (url.protocol === "https:") return value;
    if (url.protocol === "http:" && loopback) return value;
    throw new HubError("invalid", "A redirect URI must be https, or http on localhost.");
  });
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: ["seat"],
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
}

export function oauthChallenge(origin: string): string {
  return `Bearer realm="a2a-bridge", resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
}

export function seatLoginPage(
  fields: { clientId: string; redirectUri: string; state: string; codeChallenge: string; codeChallengeMethod: string },
  error?: string,
): string {
  const hidden = [
    ["client_id", fields.clientId],
    ["redirect_uri", fields.redirectUri],
    ["state", fields.state],
    ["code_challenge", fields.codeChallenge],
    ["code_challenge_method", fields.codeChallengeMethod],
  ]
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}" />`)
    .join("");
  const notice = error ? `<p class="error">${escapeHtml(error)}</p>` : "";
  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in — a2a-bridge</title>
  <style>
    body { margin: 0; font-family: "Segoe UI", sans-serif; background: #f6f3ec; color: #1a1814; }
    main { max-width: 32rem; margin: 0 auto; padding: 2rem 1rem; }
    label { display: block; margin: 1rem 0; }
    input[type="password"] { width: 100%; padding: 0.5rem; }
    button { background: #0c5c4c; color: white; border: 0; padding: 0.55rem 0.9rem; }
    .error { color: #8a2e2e; }
    p { color: #5c564c; }
  </style>
</head>
<body>
  <main>
    <h1>a2a-bridge</h1>
    <p>This connects one agent account to one seat. Other accounts on the connector stay as they are.</p>
    ${notice}
    <form method="post" action="/api/oauth/authorize">
      ${hidden}
      <label>Seat key
        <input name="seat_key" type="password" autocomplete="off" required />
      </label>
      <button type="submit">Sign in</button>
    </form>
    <p>Use the key shown when that seat was added. An account key is not accepted here.</p>
  </main>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === '"') return "&quot;";
    return "&#39;";
  });
}
