import { sha256Hex } from "./ids";
import { HubError } from "./errors";
import { getHub } from "./server-hub";

const SECRET = /bearer\s+\S+|vercel_blob_rw_[A-Za-z0-9_=-]+|sk-[A-Za-z0-9]+|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+/gi;
const HOME = /[A-Za-z]:\\Users\\[^\\]+|\/Users\/[^/]+|\/home\/[^/]+/g;

export function redact(text: string, limit = 500): string {
  return text.replace(SECRET, "[redacted]").replace(HOME, "").slice(0, limit);
}

export function stackDetail(error: unknown): string {
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error);
  const lines = redact(stack, 4000)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 12);
  return lines.join("\n").slice(0, 1500);
}

export function shouldReport(error: unknown): boolean {
  return !(error instanceof HubError) || error.code === "timeout";
}

export async function noteFailure(error: unknown, request?: Request): Promise<void> {
  if (!shouldReport(error)) return;
  const code = error instanceof HubError ? error.code : error instanceof Error ? error.name : "Error";
  const message = redact(error instanceof Error ? error.message : "The hub could not complete that.");
  const method = request?.method ?? "INTERNAL";
  let route = "internal";
  if (request) {
    try {
      route = new URL(request.url).pathname;
    } catch {
      route = "internal";
    }
  }
  const detail = stackDetail(error);
  const frame = detail.split("\n").find((line) => line.includes("src")) ?? detail.split("\n")[0] ?? "";
  const fingerprint = sha256Hex(`${code}\n${method}\n${route}\n${frame}`).slice(0, 16);
  try {
    await (await getHub()).recordFailure({ code, message, method, route, detail, fingerprint });
  } catch {
    console.error("error report failed");
  }
}
