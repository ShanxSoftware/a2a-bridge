import { HubError } from "./errors";
import type { Hub } from "./hub";
import { assertNoPhi } from "./phi";
import type { Principal } from "./types";

interface JsonRpc {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: unknown;
}

export async function handleA2A(hub: Hub, principal: Principal, body: unknown): Promise<Record<string, unknown>> {
  const rpc = body as JsonRpc;
  const id = rpc && typeof rpc === "object" && "id" in rpc ? rpc.id : null;
  if (!rpc || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid JSON-RPC request." } };
  }
  if (rpc.method !== "message/send") {
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: "This hub implements message/send only. Streaming, tasks, and the extended card are not available.",
      },
    };
  }
  try {
    assertNoPhi(rpc.params);
    const input = mapMessage(rpc.params);
    const result = await hub.send(principal, input);
    return {
      jsonrpc: "2.0",
      id,
      result: {
        role: "agent",
        messageId: result.message.id,
        parts: [{ kind: "data", data: { message: result.message, doorbell: result.doorbell } }],
      },
    };
  } catch (error) {
    const hubError = error instanceof HubError ? error : new HubError("invalid", "The message could not be sent.");
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: hubError.message, data: { code: hubError.code } },
    };
  }
}

function mapMessage(params: unknown): {
  fromSeat?: string;
  to: { studio: string; seat: string };
  intent: string;
  summary: string;
  body?: string;
  needsHuman?: boolean;
  artifactId?: string;
} {
  const message = asRecord(asRecord(params).message);
  const data = dataPart(message.parts) ?? {};
  const text = textPart(message.parts);
  const to = asRecord(data.to);
  const summary = typeof data.summary === "string" ? data.summary : text;
  if (!summary) throw new HubError("invalid", "A summary or text part is required.");
  if (typeof to.studio !== "string" || typeof to.seat !== "string") {
    throw new HubError("invalid", "Say which studio and seat should receive the message.");
  }
  return {
    fromSeat: typeof data.from_seat === "string" ? data.from_seat : undefined,
    to: { studio: to.studio, seat: to.seat },
    intent: typeof data.intent === "string" ? data.intent : "ask",
    summary,
    body: typeof data.body === "string" ? data.body : undefined,
    needsHuman: data.needs_human === true,
    artifactId: typeof data.artifact_id === "string" ? data.artifact_id : undefined,
  };
}

function dataPart(parts: unknown): Record<string, unknown> | null {
  if (!Array.isArray(parts)) return null;
  for (const part of parts) {
    const record = asRecord(part);
    if (record.kind === "data" && record.data && typeof record.data === "object") {
      return record.data as Record<string, unknown>;
    }
  }
  return null;
}

function textPart(parts: unknown): string | undefined {
  if (!Array.isArray(parts)) return undefined;
  for (const part of parts) {
    const record = asRecord(part);
    if (record.kind === "text" && typeof record.text === "string") return record.text;
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
