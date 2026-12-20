import { HubError } from "./errors";

export function characterLength(value: string): number {
  return [...value].length;
}

export const SUMMARY_MAX = 500;
export const BODY_MAX_BYTES = 4096;
export const ARTIFACT_MAX_BYTES = 3 * 1024 * 1024;

export function assertSummary(summary: string): void {
  if (!summary.trim()) {
    throw new HubError("invalid", "A summary is required.");
  }
  if (characterLength(summary) > SUMMARY_MAX) {
    throw new HubError("too_large", `Summary must be ${SUMMARY_MAX} characters or fewer.`);
  }
}

export function assertBody(body: string | undefined): void {
  if (body === undefined) return;
  if (Buffer.byteLength(body, "utf8") > BODY_MAX_BYTES) {
    throw new HubError(
      "too_large",
      "Inline body is over 4 KB. Put the content in an artefact and send the reference.",
    );
  }
}

export function assertArtifactSize(bytes: number): void {
  if (bytes > ARTIFACT_MAX_BYTES) {
    throw new HubError("too_large", "Artefacts must be 3 MB or smaller.");
  }
}

const MEDIA_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;

export function assertContentType(value: string): string {
  const type = value.trim().toLowerCase();
  if (!MEDIA_TYPE.test(type)) {
    throw new HubError("invalid", "The content type must be a media type such as text/plain.");
  }
  return type;
}

export function safeContentType(value: string): string {
  const type = value.trim().toLowerCase();
  return MEDIA_TYPE.test(type) ? type : "application/octet-stream";
}
