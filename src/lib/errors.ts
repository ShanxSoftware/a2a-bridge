export const ERROR_CODES = [
  "kill_switch",
  "unauthorized",
  "too_large",
  "not_found",
  "forbidden",
  "invalid",
  "closed",
  "timeout",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class HubError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "HubError";
    this.code = code;
  }
}

export function errorBody(error: HubError): { error: string; code: ErrorCode } {
  return { error: error.message, code: error.code };
}

export function errorStatus(code: ErrorCode): number {
  switch (code) {
    case "unauthorized":
      return 401;
    case "forbidden":
    case "kill_switch":
      return 403;
    case "not_found":
      return 404;
    case "closed":
      return 409;
    case "too_large":
      return 413;
    case "timeout":
      return 504;
    default:
      return 400;
  }
}
