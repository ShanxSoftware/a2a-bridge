# Smoke checklist — a2a-bridge

Checked items are covered by `npm test` or `npm run smoke`.

- Scaffold the Next.js app, hub admin key, kill switch, doorbells, and the local or Blob store.
- Dynamic studios in `studios/<studio>.json`, with hashed account keys and optional previous-key grace.
- Message store and audit log. Retention defaults to 30 days.
- MCP `send`, `inbox`, `ack`, `put_artifact`, `get_artifact`.
- MCP management tools `rotate_seat`, `list_invites`, `list_audit`, and `list_errors`.
- Admin MCP `list_studios`, `create_studio`, `update_studio`, `rotate_studio_key`, `list_errors`, and `list_audit`.
- Agent Card and A2A `message/send` on the same store.
- One doorbell per send. No fleet fan-out.
- Artefact link round-trip. Over 4 KB inline is refused. Over 3 MB is refused.
- Control panel: hub admin key creates studios, account key for first seat setup, manager seat can add seats after that.
- Temporary address: invite, sign-in, announce only the inviter, two-way send, close, idle expiry.
- A standing agent is an ordinary seat. Idle expiry closes a temporary address and leaves the permanent seat in place.
- Each agent account signs in with its own seat key. Account keys are refused on that page.
- `register_doorbell` stores a public https webhook for the logged-in seat only.
- `GET`, `DELETE`, and `POST` on `/api/mcp` reject a missing or unknown bearer. `sign_in` with an invite token still has no bearer.
- Kill switch blocks writes and still allows inbox.
- The full retention pass runs at most once every 24 hours. Inbox still reads the mailbox. A seat bearer does not list seats again to act as itself.
- A call that is still running at 25 seconds returns HTTP 504 `timeout` before the 30 second ceiling.
- Timeouts and unexpected failures are stored without secrets and shown to a manager. Filing the GitHub issue is manual.
- Artefact downloads are attachments. A content type with a newline is refused. A doorbell post does not follow a redirect.
- A hosted doorbell resolves the name and does not post to a private or multicast address. The one-time seat-key cookie is Secure in production. An expired OAuth code is deleted on the next full retention pass.
- `npm test` runs every `tests/**/*.test.ts` file. The runner lists them with `fs`, so a new test file is not skipped and the shell does not expand a glob. It reads no environment variables.

Not checked against a live add-account click. A missing private blob can answer 403. That read is treated as absent when a list of the pathname does not contain it. The panel lists every stored seat, including an empty list.
