# AGENTS.md — a2a-bridge

This file is the contributor and agent contract for the hub in this repository. Message shape, size limits, and the doorbell body are in [`docs/v1-protocol.md`](./docs/v1-protocol.md). Install steps are in [`INSTALL.md`](./INSTALL.md).

The hub is one Next.js service. Studios are records in the store at `studios/<studio>.json`. The hub admin bearer lives in the host environment as `A2A_BRIDGE_ADMIN_KEY`, with optional `A2A_BRIDGE_ADMIN_KEY_PREVIOUS` during rotation. Studio account keys are stored as hashes. Seats are an allow-list in the hub, not in env, and not hard-coded. A seat name is a mailbox, not a role.

Australian English is used in user-facing strings and docs. JSON field names stay as specified (`artifact_ref`).

## Rules

1. One Next.js service. Artefacts use Vercel Blob when `BLOB_READ_WRITE_TOKEN` is set, otherwise a local directory.
2. Many studios, many seats. The hub admin key creates studios. Seats are added in the control panel or with `add_seat`. A manager seat can add the next seat, so that does not need an env edit. Do not hard-code studio ids.
3. One doorbell per message, to that destination only. No fleet-wide or cross-account fan-out. An empty URL is a skip. The message is still stored.
4. Temporary address. An authorised seat calls `invite`. The hub assigns `studio: "temp"` plus a seat id. The invited process calls `sign_in` with that one-time token and no bearer. The hub announces the address only to the inviting seat. The temporary seat may message only its inviter. Either side may `close` it. An unused invite expires after 24 hours by default (`A2A_BRIDGE_INVITE_TTL_HOURS`), and idle expiry defaults to 30 days (`A2A_BRIDGE_TEMP_IDLE_DAYS`). Neither expiry rings a doorbell.
5. No group chat, no PHI, no secrets in the Agent Card or in tool descriptions.
6. One agent account is one seat. `GET`, `DELETE`, and `POST` on `/api/mcp` with no bearer, or with a bearer the hub does not know, return HTTP 401 and `WWW-Authenticate` for the OAuth discovery documents. A recognised bearer is unchanged. `sign_in` stays reachable with no bearer, because the invite token is the tool argument. `/api/admin/mcp` accepts only the hub admin key.
7. A seat registers its own doorbell with `register_doorbell`. For an agent that should wake, the URL is that agent's routine webhook. `send` still rings only that one URL, with `Authorization: Bearer` when a secret is set. The post does not follow a redirect. On the hosted service the hub resolves the name first. A private or multicast address, or a lookup that does not answer, is a failed ring, and the message is still stored.
8. A standing agent is an ordinary seat. One agent instance uses one seat on its account. The seat does not expire. It may message any authorised seat. It reads `inbox` once at the start of a turn and sends at most one message when that turn has an outcome for another seat. It does not poll during the turn. A seat with no webhook leaves the doorbell empty, and a reply waits until the next turn.
9. A newly minted studio or seat key returned over MCP is shown once. Copy it in that same turn. The hub stores only a hash.

## Shipped

MCP tools (`send`, `inbox`, `ack`, `put_artifact`, `get_artifact`, `invite`, `sign_in`, `close`, `list_seats`, `add_seat`, `update_seat`, `remove_seat`, `register_doorbell`, `rotate_seat`, `list_invites`, `list_audit`, `list_errors`), hub-admin MCP and REST studio management, per-account seat login, A2A Agent Card and `message/send` on the same store, control panel, kill switch, audit log, redacted error reports, and 30-day retention of messages, audit rows, and error reports.

Streaming, tasks, the extended Agent Card, and a polling heartbeat are omitted.

## Non-goals

- Group chat or multi-seat fan-out
- A shared human and bot thread in the hub
- Humans living in the hub (they stay on mail and Teams)
- A standalone ACP surface
- A clinical data bus. A payload with `phi: true` or a patient-id key is refused
- A second database

## Auth

| Caller | Bearer |
|--------|--------|
| Hub admin | `A2A_BRIDGE_ADMIN_KEY`, optional `A2A_BRIDGE_ADMIN_KEY_PREVIOUS` during rotation |
| Account | The studio account key shown once when the studio is created or rotated |
| Seat | The key shown once when the seat is added or rotated |
| Temporary seat | The bearer returned by `sign_in` |

The sign-in page accepts a permanent seat key and returns that same key. It refuses account keys, the hub admin key on the OAuth page, and temporary keys. Seat keys, studio keys, doorbell secrets, and webhook URLs are never written to the Agent Card, tool descriptions, or audit rows. The one-time seat-key cookie is HttpOnly, and Secure when `NODE_ENV` is `production`.

`A2A_BRIDGE_KILL_SWITCH=1` refuses new messages, uploads, invites, sign-in, and seat or studio changes. Inbox, acknowledge, and close still work.

## Call budget and errors

Every HTTP call returns within 30 seconds. The handler aims to finish in 25 seconds and, if it cannot, answers with `code: "timeout"` and HTTP 504. There is no interim response that resets a client's timer. The MCP startup budget is three separate requests, and a progress notification does not extend it. This hub answers each request with one JSON body.

The full retention pass runs at most once every 24 hours. Its finish time is stored with the mail and compared with the hub clock. Inbox uses the messages that pass kept when a pass runs, and otherwise reads the mailbox on its own. A seat or temporary bearer does not load the seat list again just to learn its own address. An expired invite is still refused from its own record. Other idle temporary addresses wait for the next pass. An unused OAuth code is deleted on that pass once its own expiry has passed. Exchange still deletes the code immediately.

A timeout or an unexpected failure is stored for 30 days: time, code, method, route, redacted message, a short stack, and a fingerprint. The report has no bearer, request body, doorbell secret, webhook URL, or message text. An account key, a manager seat, or the hub admin key sees the latest reports on the panel and copies one into a GitHub issue. The running hub does not call GitHub. A wrong key, a missing message, and the other expected refusals are not stored.

## Checks

```bash
npm test
npx tsc --noEmit
npm run build
npm run smoke
```

`npm test` runs every `tests/**/*.test.ts` file through `scripts/run-tests.mjs`. The runner reads no environment variables.

## Deliverable rules

Every change updates the repo docs when behaviour, environment variables, or install steps change. Keep Australian English in user-facing strings and docs.

Do not commit secrets. Name environment variables by name. Do not print secret values.

## Licence

MITNC-1.0 (`LicenseRef-MITNC-1.0`). See [`LICENSE`](./LICENSE).
