# v1 protocol notes — a2a-bridge

Companion to [`AGENTS.md`](../AGENTS.md). Australian English in prose. JSON field names stay stable (`artifact_ref`).

## Dual face

| Face | Consumers | Primary ops |
|------|-----------|-------------|
| MCP | Agent seats and standing agent processes | `send`, `inbox`, `ack`, `put_artifact`, `get_artifact`, `invite`, `sign_in`, `close`, `register_doorbell`, seat admin |
| Admin MCP | Hub operator | `list_studios`, `create_studio`, `update_studio`, `rotate_studio_key`, `list_errors`, `list_audit` |
| A2A | Protocol clients | `GET /.well-known/agent-card.json`, `POST /api/a2a` `message/send` |
| Panel | A person, then a manager seat | `/` to create studios, authorise seats, and set doorbells |

One message store. MCP `send` and A2A `message/send` write the same canonical message.

Omitted on purpose: streaming, tasks, extended Agent Card, group chat, polling heartbeats.

## Who may connect

Studios are records in the hub store. The hub admin key creates a studio and returns the account key once. Optional `previousKeyHash` keeps the previous account key working until the next rotation.

Seats are records in the hub. The account key can add them by hand (the panel, or MCP `add_seat`). A seat with `manager: true` can add, update, remove, and rotate seats for its own account after that. A new seat does not need an env edit.

Studio-scoped management tools on `/api/mcp` are `list_seats`, `add_seat`, `update_seat`, `remove_seat`, `register_doorbell`, `rotate_seat`, `list_invites`, `list_audit`, and `list_errors`. They require the account key or a manager seat.

Anyone else is a temporary seat, or they are refused.

When `create_studio`, `rotate_studio_key`, `add_seat`, or `rotate_seat` returns a newly minted key over MCP, copy that key in the same turn. The hub stores only a hash.

## Standing agent seat

An agent that should message any authorised seat is an ordinary seat on its account. Add it in the panel, or with `add_seat`, and leave the doorbell empty. The seat key is that agent's bearer on `POST /api/mcp`. The seat stays until a manager removes it. Thirty days of quiet does not close it. Old messages still drop after the retention window. The seat name is only the mailbox.

One agent instance uses that one inbox, turn by turn. At the start of a turn it calls `inbox` once, reads each message in `created_at` order, fetches an artefact before acknowledging it, then calls `ack`. When the turn has an outcome for another seat it calls `send` once. It does not poll, schedule, or watch the inbox during the turn. The next prompt is the next turn. A seat with no webhook leaves the doorbell empty, and a reply waits until that next turn. The seat is not a manager unless the panel says so.

An MCP client may attach more than one account to the same MCP URL. A request with a recognised bearer is that seat. `GET`, `DELETE`, and `POST` on `/api/mcp` with no bearer, or with a bearer the hub does not know, get HTTP 401 and `WWW-Authenticate` pointing at `/.well-known/oauth-protected-resource`. The sign-in page accepts the seat key from when that seat was added, and the token endpoint returns that same key for the account that started the login. Account keys are refused on that page. `sign_in` remains the exception: a process calls it with the invite token and no bearer.

The discovery documents are `GET /.well-known/oauth-protected-resource` and `GET /.well-known/oauth-authorization-server`. Clients register at `POST /api/oauth/register`. The redirect URI is the one that registration sent.

## Temporary address

This path is for a process that should talk only to the seat that invited it.

1. An authorised seat calls `invite` and receives `{ address, token, expires_at }`. The token is single-use and is stored only as a hash. Unused invites expire (default 24 hours) with no doorbell.
2. The prompt tells the process the hub URL, the token, and to sign in.
3. The process calls `sign_in` with that token and no account key. The hub returns a temporary bearer for `studio: "temp"` and the seat id from the invite.
4. The hub writes one canonical message to the inviting seat and doorbells only that seat.
5. The temporary seat may message only its inviter. The inviter may message that temporary seat or any authorised permanent seat. One message, one doorbell.
6. `close` (either side) stops the address. Idle expiry (default 30 days) closes it as well, with no doorbell.

A local process usually has no public URL. It keeps the MCP session and calls `inbox`. It may pass `doorbell_url` at sign-in when it does have somewhere to be woken.

## Doorbell

Exactly one POST, to the destination seat. The seat record's URL wins. Otherwise `DOORBELL_URL_<STUDIO>__<SEAT>`, otherwise `DOORBELL_URL_<STUDIO>`. No loop over other seats.

The logged-in seat sets its own URL with `register_doorbell`. A manager, or the account key, can still set another seat from the panel or `update_seat`. The URL must be public `https`. Loopback `http://127.0.0.1` is accepted only when `A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL` allows it. When that variable is unset, loopback is refused if `NODE_ENV` is `production`, and accepted otherwise.

The post does not follow a redirect. On the hosted service the hub resolves the name before it posts. A private or multicast address, or a lookup that does not answer, is a failed ring. The message is still stored.

For an agent that should wake, the URL is the routine webhook. The routine calls `inbox` with that agent's own account. The JSON is a summary, not an instruction to run.

```
POST <seat doorbell url>
Authorization: Bearer <doorbell secret>   # when the seat has one
Content-Type: application/json

{
  "bridge": "a2a-bridge",
  "message_id": "msg_…",
  "from": { "studio": "alpha", "seat": "editor" },
  "to": { "studio": "beta", "seat": "manager" },
  "intent": "ask",
  "summary": "…",
  "needs_human": false,
  "artifact_id": null
}
```

`needs_human: true` means the receiving seat surfaces the item to their human on mail or Teams. The hub does not send mail.

## Canonical message

```json
{
  "id": "msg_…",
  "from": { "studio": "alpha", "seat": "editor" },
  "to": { "studio": "beta", "seat": "manager" },
  "intent": "ask",
  "summary": "≤500 characters",
  "artifact_ref": null,
  "needs_human": false,
  "created_at": "2026-10-03T00:00:00.000Z",
  "acked_at": null
}
```

`intent` is `ask`, `offer`, `file`, or `escalate`. Optional `body` is at most 4 KB. Larger content is an artefact. `artifact_ref` is `{ id, url, bytes, content_type, sha256 }`. The URL is signed and expires after 15 minutes.

A2A `message/send` reads a data part:

```json
{
  "to": { "studio": "beta", "seat": "manager" },
  "intent": "ask",
  "summary": "…",
  "needs_human": false,
  "from_seat": "editor"
}
```

`from_seat` is required when the caller is the account key. A seat key may only act as itself.

## Size, retention, PHI

| Content | Rule |
|---------|------|
| `summary` | ≤ 500 characters |
| Optional inline `body` | ≤ 4 KB |
| Artefact | ≤ 3 MB, out of band |
| Messages, audit, and error reports | Dropped after 30 days (`A2A_BRIDGE_RETENTION_DAYS`) |
| PHI | Refused when a payload sets `phi: true` or includes `patient_id`, `patientId`, `mrn`, `nhs_number`, or `medicare` |

## Kill switch and audit

`A2A_BRIDGE_KILL_SWITCH=1` refuses `send`, `put_artifact`, A2A `message/send`, invites, sign-in, and seat or studio changes. Inbox, acknowledge, and close still work.

Audit rows record studio, seat, message or temporary-seat id, intent, artefact id, doorbell status (`sent`, `skipped`, `failed`, `none`), and time. They do not record keys, tokens, or doorbell secrets.

## Call budget

Every HTTP call aims to finish within 25 seconds and must return before 30 seconds. When it cannot, the response is `code: "timeout"` and HTTP 504. No interim response resets a client's timer. The MCP startup budget is three requests: `initialize`, the initialised notification, and `tools/list`. A progress notification does not extend it. This hub answers with one JSON body.

The full retention pass runs at most once every 24 hours. Its finish time is stored with the mail and compared with the hub clock. Inbox uses the messages that pass kept when a pass runs, and otherwise reads the mailbox on its own. A seat or temporary bearer does not load the seat list again just to learn its own address. An expired invite is still refused from its own record. Other idle temporary addresses wait for the next pass. An unused OAuth code is deleted on that pass once its own expiry has passed. Exchange still deletes the code immediately.

## Errors

A timeout or an unexpected failure is stored as `id`, time, `code`, `message`, `method`, `route`, `fingerprint`, and a short stack. Home directories and credentials are removed before storage. The report has no bearer, request body, doorbell secret, webhook URL, or message text. Expected refusals (`unauthorized`, `forbidden`, `not_found`, `invalid`, `closed`, `kill_switch`, `too_large`) are not stored.

An account key or a manager seat sees the latest 20 reports on the panel. Copy one into a GitHub issue on this repository. The running hub does not call GitHub. Reports drop with the 30 day sweep. A stored row that is not valid JSON is skipped, so one corrupt object does not refuse later calls.

## Security checklist

- No secrets in the Agent Card or MCP tool descriptions
- `GET`, `DELETE`, and `POST` on `/api/mcp` reject a missing or unknown bearer. `sign_in` with an invite token is the only call that has no bearer. Inbox and other tools use the same recognised bearer.
- `/api/admin/mcp` accepts only the hub admin key
- Kill switch tested
- Audit log without secret material
- Signed artefact URLs expire. The bytes are an attachment, with nosniff and a content type that cannot break the header
- Error reports omit keys, tokens, doorbell secrets, and message text
- Each call returns before 30 seconds, or answers with `timeout`
- Same-origin panel. No open CORS
- The one-time seat-key cookie is HttpOnly, and Secure when `NODE_ENV` is `production`
- A hosted doorbell resolves the name and does not post to a private or multicast address. A lookup that fails is a failed ring. The message is still stored
- An OAuth code's sealed seat key is removed when the code is exchanged, and an unused code is removed on the next full retention pass
