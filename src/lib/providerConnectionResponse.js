import { AI_PROVIDERS } from "@/shared/constants/providers";

const SENSITIVE_FIELD = /(?:api.?key|access.?key|access.?token|refresh.?token|id.?token|session.?token|secret|password|credential|private.?key|authorization|cookie)/i;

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

function redactValue(value, secrets) {
  if (typeof value === "string") {
    let safe = value;
    for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
      if (secret) safe = safe.split(secret).join("[REDACTED]");
    }
    return safe;
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  if (!value || typeof value !== "object") return value;
  const safe = {};
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_FIELD.test(key)) continue;
    safe[key] = redactValue(child, secrets);
  }
  return safe;
}

/**
 * Remove credential-bearing fields and scrub their known values from diagnostic
 * strings before returning provider connection data to an API client.
 */
export function redactProviderConnectionValue(connection, value) {
  return redactValue(value, collectSecrets(connection));
}

export function toProviderConnectionResponse(connection) {
  return redactProviderConnectionValue(connection, connection);
}
