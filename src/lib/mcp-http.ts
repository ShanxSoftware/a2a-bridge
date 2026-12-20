import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { errorBody, HubError } from "./errors";
import { noteFailure, redact } from "./report";

export async function toolError(error: unknown, request: Request) {
  await noteFailure(error, request);
  const hubError = error instanceof HubError ? error : new HubError("invalid", "The hub could not complete that.");
  if (!(error instanceof HubError)) {
    console.error("mcp tool failure", { message: redact(error instanceof Error ? error.message : "unknown") });
  }
  return { isError: true as const, content: [{ type: "text" as const, text: JSON.stringify(errorBody(hubError)) }] };
}

export function toolOk(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export async function handleMcp(
  request: Request,
  name: string,
  register: (server: McpServer) => void,
): Promise<Response> {
  const server = new McpServer({ name, version: "1.0.0" });
  register(server);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: 6 * 1024 * 1024,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}
