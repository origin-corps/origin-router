import { AI_PROVIDERS } from "@/shared/constants/providers";

const SENSITIVE_FIELD = /(?:api.?key|api.?token|access.?key|access.?token|refresh.?token|id.?token|session.?token|glm.?token|zcode.?jwt.?token|zai.?business.?token|copilot.?token|mimo.?pass.?token|secret|password|credential|private.?key|authorization|cookie)/i;
const DIAGNOSTIC_FIELD = /(?:error|message|diagnostic|description|detail|warning|statusText)/i;

export function usesAwsCredentialForm(provider) {
  return AI_PROVIDERS[provider]?.credentialForm === "aws";
}

function collectSecrets(value, secrets = new Set(), insideSensitiveField = false) {
  if (!value || typeof value !== "object") return secrets;
  for (const [key, child] of Object.entries(value)) {
    const isSensitive = insideSensitiveField || SENSITIVE_FIELD.test(key);
    if (isSensitive && typeof child === "string" && child.length > 0) secrets.add(child);
    else if (isSensitive && typeof child === "number") secrets.add(String(child));
    collectSecrets(child, secrets, isSensitive);
  }
  return secrets;
}

function scrubDiagnostic(value, secrets) {
  if (typeof value !== "string") return value;
  let safe = value;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (!secret) continue;
    // Match credentials as standalone tokens so short values cannot corrupt words or IDs.
    const escaped = [...secret].map((char) => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
    // Long credential values are distinctive: redact them even when embedded in provider payload text.
    // Short values retain token boundaries to avoid corrupting ordinary diagnostic words.
    const useBoundaries = secret.length < 8;
    const leftBoundary = useBoundaries && /^[A-Za-z0-9_]$/.test(secret[0]) ? "(?<![A-Za-z0-9_])" : "";
    const rightBoundary = useBoundaries && /^[A-Za-z0-9_]$/.test(secret[secret.length - 1]) ? "(?![A-Za-z0-9_])" : "";
    const pattern = new RegExp(leftBoundary + escaped + rightBoundary, "g");
    safe = safe.replace(pattern, "[REDACTED]");
  }
  return safe;
}
function redactValue(value, secrets, fieldName = "", insideDiagnostic = false) {
  if (typeof value === "string") {
    return insideDiagnostic || DIAGNOSTIC_FIELD.test(fieldName) ? scrubDiagnostic(value, secrets) : value;
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets, fieldName, insideDiagnostic || DIAGNOSTIC_FIELD.test(fieldName)));
  if (!value || typeof value !== "object") return value;
  const safe = {};
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_FIELD.test(key)) continue;
    safe[key] = redactValue(child, secrets, key, insideDiagnostic || DIAGNOSTIC_FIELD.test(key));
  }
  return safe;
}

/** Remove credential fields and scrub known values from diagnostic strings. */
export function redactProviderConnectionValue(connection, value) {
  const secrets = collectSecrets(connection);
  if (typeof value === "string") return scrubDiagnostic(value, secrets);
  return redactValue(value, secrets);
}

export function toProviderConnectionResponse(connection) {
  return redactProviderConnectionValue(connection, connection);
}
