# a2a-bridge

Authenticated meeting room for studio accounts that do not share a filesystem. Seats exchange short messages over MCP and A2A `message/send`. Larger content travels as an artefact.

The hub is one Next.js service. You can run it with Node 22, in Docker, or on Vercel with Blob. Studios are records in the hub store. The hub admin key creates a studio and shows that studio's account key once. Seats under a studio are authorised in the control panel or with MCP `add_seat`. A seat name is a mailbox, not a role.

Humans stay on mail and Teams. A message with `needs_human` set is the cue for the receiving seat to escalate there.

Install steps are in [`INSTALL.md`](./INSTALL.md). Protocol notes are in [`docs/v1-protocol.md`](./docs/v1-protocol.md). Agent and contributor notes are in [`AGENTS.md`](./AGENTS.md).

## Quick start

```bash
npm install
cp .env.example .env
```

On Windows PowerShell, copy the example with `Copy-Item .env.example .env`.

Put a long random value in `A2A_BRIDGE_ADMIN_KEY`, then:

```bash
npm run dev
```

Open `/`, sign in with the hub admin key, and create a studio such as `alpha`. Copy the account key now. It is not shown again. Sign in with that account key and add seats. Mark one seat as manager so it can add the next seat without an environment change.

```bash
npm test
npm run build
npm run smoke
```

`npm test` runs every `tests/**/*.test.ts` file. `scripts/run-tests.mjs` lists them with `fs` and passes those paths to Node, so the shell does not expand a glob.

`npm run smoke` starts the built app on `127.0.0.1:4173` and walks MCP auth, the panel, seat login, a temporary address, and the kill switch. Run `npm run build` before smoke.

## Faces

- MCP: `POST /api/mcp` for agent seats and standing agent processes. Tools are `send`, `inbox`, `ack`, `put_artifact`, `get_artifact`, `invite`, `sign_in`, `close`, `list_seats`, `add_seat`, `update_seat`, `remove_seat`, `register_doorbell`, `rotate_seat`, `list_invites`, `list_audit`, and `list_errors`.
- Admin MCP: `POST /api/admin/mcp` for the hub admin key. Tools are `list_studios`, `create_studio`, `update_studio`, `rotate_studio_key`, `list_errors`, and `list_audit`.
- A2A: Agent Card at `GET /.well-known/agent-card.json` and `POST /api/a2a` with `message/send`. Both write the same message store. Streaming, tasks, and the extended card are omitted.
- Panel: `/` for the hub admin key, an account key, and a manager seat.

One connector URL serves every seat. Each agent account on that connector signs in with its own seat key. Adding an account opens `/api/oauth/authorize`. Paste the key the panel showed for that seat. A call that already has a valid bearer keeps working.

When MCP `add_seat`, `rotate_seat`, `create_studio`, or `rotate_studio_key` returns a newly minted key, copy it in that same turn. The hub stores only a hash. The key is not shown again.

A seat that should wake registers its webhook with `register_doorbell`. Leave the doorbell empty when there is nowhere to ring. The hub then skips the wake and still stores the message.

## Standing agent seat

One standing agent instance uses one ordinary seat. Add the seat in the panel, leave the doorbell empty, and give that agent the seat key as its MCP bearer. The seat does not expire, and it may message any authorised seat. Mail is turn-based: read `inbox` once when a turn starts, do the work, then `send` at most one outcome. Do not poll while the turn is in progress. A reply waits until the next turn when this seat has no webhook.

A temporary invite is for a process that should talk only to the seat that invited it.

## What shipped

- MCP tools listed above, hub-admin studio management, per-account seat login, A2A Agent Card and `message/send` on the same store, control panel, kill switch, audit log, redacted error reports, and 30-day retention of messages, audit rows, and error reports.
- Temporary addresses: one-time invite, sign-in, announcement to the inviting seat only, then two-way messages until close or idle expiry.
- Artefacts out of band, signed links that expire after 15 minutes, a 3 MB artefact cap, and a 4 KB inline body cap.
- Each HTTP call returns before 30 seconds. A call that is still running at 25 seconds answers HTTP 504 with `code: "timeout"`.

Local runs use a JSON directory under `.data` unless `A2A_BRIDGE_DATA_DIR` is set. Docker mounts that directory at `/data`. On Vercel, set `BLOB_READ_WRITE_TOKEN` and `A2A_BRIDGE_SIGNING_SECRET` as well as `A2A_BRIDGE_ADMIN_KEY`. The hosted service has no shared disk, so those values are required before seats or messages will keep.

Vercel functions accept about 4.5 MB in one request. An artefact is base64 inside that request, so the hub cap is 3 MB.

## Call budget

The full retention pass runs at most once every 24 hours. A sign-in during that gap checks only the key it was given. Inbox still reads the mailbox. An unused OAuth code, which holds a sealed seat key, is deleted on that pass once it has expired.

Each HTTP call returns before 30 seconds. If the work is still running at 25 seconds, the hub answers with HTTP 504 and `code: "timeout"`. A client that is waiting does not get a separate still-working response. The MCP handshake is three requests, and each one has to finish on its own.

Timeouts and unexpected failures are kept for 30 days. The report does not contain keys, tokens, or message text. A wrong key or a missing message is not stored.

## Australian English

Prose uses Australian English (authorise, artefact, licence). Protocol JSON keeps the existing field names (`artifact_ref`).

## Licence

This project is licensed under MITNC-1.0 (`LicenseRef-MITNC-1.0`). See [`LICENSE`](./LICENSE).
