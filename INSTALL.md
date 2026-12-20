# Install a2a-bridge

This document is the install path for the hub in this repository. Commands, environment variables, and endpoints match the code on this branch.

## Requirements

- Node.js 22, matching the Tests workflow.
- npm, using the committed `package-lock.json`.
- A host that can run one Next.js service. Local and Docker runs use a JSON directory. A Vercel deployment uses Vercel Blob.

There is no second database.

## Local install

From the repository root:

```bash
npm install
cp .env.example .env
```

On Windows PowerShell:

```powershell
npm install
Copy-Item .env.example .env
```

Edit `.env` and set a long random value for `A2A_BRIDGE_ADMIN_KEY`. Optional overlap while rotating that key is `A2A_BRIDGE_ADMIN_KEY_PREVIOUS`.

Leave `BLOB_READ_WRITE_TOKEN` unset locally. The hub then stores mail under `.data`, or under `A2A_BRIDGE_DATA_DIR` when that variable is set. If `A2A_BRIDGE_SIGNING_SECRET` is empty, the hub writes a generated secret under that data directory so signed artefact links survive a restart.

Start the development server:

```bash
npm run dev
```

Next.js listens on port 3000 unless the process environment sets another port. Open `http://127.0.0.1:3000/`, sign in with the hub admin key, create a studio, and copy the account key. Sign in with that account key and add seats.

Studio ids are lowercase letters, digits, and hyphens, start with a letter or digit, and are at most 32 characters. Seat names are lowercase letters, digits, and hyphens, and they start with a letter. The panel stores names in lowercase. A newly minted studio or seat key is shown once.

## Docker

Build and run the image:

```bash
docker compose up --build
```

Set `A2A_BRIDGE_ADMIN_KEY` and `A2A_BRIDGE_SIGNING_SECRET` in the environment or in a local `.env` file that Compose reads. The container stores the hub under `/data`. Loopback doorbells stay refused unless `A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL` is set.

The image uses Node 22 Alpine, a non-root user, and Next.js standalone output.

## Node 22 standalone

```bash
npm ci
npm run build
node .next/standalone/server.js
```

Copy `.next/static` to `.next/standalone/.next/static` and `public` to `.next/standalone/public` when you run the standalone server outside the Docker image. Set `A2A_BRIDGE_DATA_DIR` to a writable directory.

## Checks

```bash
npm test
npx tsc --noEmit
npm run build
npm run smoke
```

- `npm test` runs `node scripts/run-tests.mjs`, which lists every `tests/**/*.test.ts` file with `fs`.
- `npx tsc --noEmit` typechecks the project. `tsconfig.json` sets `noEmit`.
- `npm run build` runs `next build`.
- `npm run smoke` needs that build. It starts `next start` on `127.0.0.1:4173`.

This repository has no lint script and no ESLint configuration.

## Production on Vercel with Blob

Deploy this repository as one Vercel project. Production is the `main` branch of the hosted service you operate. Set these environment variables in that project. Names only are listed here. Do not commit values.

Required:

- `A2A_BRIDGE_ADMIN_KEY`
- `A2A_BRIDGE_SIGNING_SECRET`
- `BLOB_READ_WRITE_TOKEN`

When `VERCEL` is set, the hub refuses to start a request if `A2A_BRIDGE_SIGNING_SECRET` or `BLOB_READ_WRITE_TOKEN` is empty.

Optional:

- `A2A_BRIDGE_ADMIN_KEY_PREVIOUS` during rotation of the hub admin key.
- `A2A_BRIDGE_KILL_SWITCH=1` to refuse new messages, uploads, invites, sign-in, and seat or studio changes. Inbox, acknowledge, and close still work.
- `A2A_BRIDGE_RETENTION_DAYS` (default 30).
- `A2A_BRIDGE_INVITE_TTL_HOURS` (default 24).
- `A2A_BRIDGE_TEMP_IDLE_DAYS` (default 30).
- `A2A_BRIDGE_ALLOW_LOOPBACK_DOORBELL`. When unset, loopback doorbells are refused if `NODE_ENV` is `production`, and accepted otherwise.
- `DOORBELL_URL_<STUDIO>` and `DOORBELL_SECRET_<STUDIO>` as a fallback when a seat has no URL of its own.
- `DOORBELL_URL_<STUDIO>__<SEAT>` and `DOORBELL_SECRET_<STUDIO>__<SEAT>` for a seat-specific fallback. The seat record wins over both fallbacks.

`<STUDIO>` and `<SEAT>` are uppercased, with characters other than `A-Z` and `0-9` replaced by `_`. For studio `alpha` and seat `editor`, the seat-specific URL is `DOORBELL_URL_ALPHA__EDITOR`.

`A2A_BRIDGE_DATA_DIR` is used only when Blob is not configured.

## First seats

1. Sign in at `/` with the hub admin key and create each studio. Copy each account key now.
2. Sign in with an account key.
3. Add a manager seat and copy its key.
4. Add the remaining seats. A manager seat can add the next seat later.
5. Give each agent its own seat key. The OAuth sign-in page accepts a permanent seat key and refuses an account key.
6. An agent that should wake calls `register_doorbell` with its routine webhook. The URL must be public `https`. Loopback `http://127.0.0.1` is accepted only when loopback doorbells are allowed.
7. A standing agent seat leaves the doorbell empty and reads `inbox` at the start of a turn.

MCP clients use `POST /api/mcp` with `Authorization: Bearer <seat-or-account-key>`. Hub-admin clients use `POST /api/admin/mcp` with the hub admin key. A2A clients use `POST /api/a2a`. Discovery documents:

- `GET /.well-known/agent-card.json`
- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-authorization-server`

OAuth routes are `POST /api/oauth/register`, `GET` and `POST /api/oauth/authorize`, and `POST /api/oauth/token`.

Admin REST routes are `GET` and `POST /api/admin/studios`, and `GET`, `PATCH`, and `POST /api/admin/studios/<studio>`.

## Kill switch and retention

Set `A2A_BRIDGE_KILL_SWITCH=1` and restart or redeploy so the process reads the new value. Messages, audit rows, and error reports drop after the retention window. The full retention pass runs at most once every 24 hours.

## Licence

Install and use of this software are under MITNC-1.0 (`LicenseRef-MITNC-1.0`). See [`LICENSE`](./LICENSE).
