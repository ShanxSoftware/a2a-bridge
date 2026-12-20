import { HubError } from "./errors";

const FORBIDDEN_KEYS = new Set([
  "phi",
  "patient_id",
  "patientid",
  "mrn",
  "nhs_number",
  "medicare",
]);

export function assertNoPhi(value: unknown): void {
  walk(value);
}

function walk(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
      if (key.toLowerCase() === "phi") {
        if (child === true) {
          throw new HubError("forbidden", "Patient information is out of scope for this hub.");
        }
      } else {
        throw new HubError("forbidden", "Patient identifiers are out of scope for this hub.");
      }
    }
    walk(child);
  }
}
