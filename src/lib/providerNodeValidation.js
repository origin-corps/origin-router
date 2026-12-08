export const VALID_PROVIDER_NODE_TYPES = [
  "openai-compatible",
  "anthropic-compatible",
  "custom-embedding",
];

export const VALID_OPENAI_API_TYPES = ["chat", "responses"];
export const VALID_ANTHROPIC_API_TYPES = ["messages"];

const DNS_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4_DECIMAL_REGEX = /^(0|[1-9]\d{0,2})(?:\.(0|[1-9]\d{0,2})){3}$/;

function isValidHostSyntax(rawHost) {
  if (!rawHost || rawHost.length > 253) return false;
  if (rawHost.includes("%") || rawHost.includes("..")) return false;
  if (rawHost.startsWith(".") || rawHost.endsWith(".")) return false;

  if (rawHost.startsWith("[")) {
    return rawHost.endsWith("]");
  }

  if (IPV4_DECIMAL_REGEX.test(rawHost)) {
    return rawHost.split(".").every((octet) => Number(octet) <= 255);
  }

  const labels = rawHost.split(".");
  if (/^\d+$/.test(labels[labels.length - 1])) return false;
  return labels.every((label) => DNS_LABEL_REGEX.test(label));
}

function parseAuthority(rawAuthority) {
  if (!rawAuthority) {
    return { error: "Invalid base URL: missing host" };
  }
  if (rawAuthority.includes("@")) {
    return { error: "Invalid base URL: credentials are not allowed in the URL" };
  }

  if (rawAuthority.startsWith("[")) {
    const closeIdx = rawAuthority.indexOf("]");
    if (closeIdx === -1) {
      return { error: "Invalid base URL: malformed IPv6 host" };
    }
    const rawHost = rawAuthority.slice(0, closeIdx + 1);
    const rest = rawAuthority.slice(closeIdx + 1);
    if (rest) {
      if (!rest.startsWith(":")) {
        return { error: "Invalid base URL: invalid host" };
      }
      const rawPort = rest.slice(1);
      if (!/^\d+$/.test(rawPort)) {
        return { error: "Invalid base URL: invalid port" };
      }
      const port = Number(rawPort);
      if (port < 1 || port > 65535 || String(port) !== rawPort) {
        return { error: "Invalid base URL: invalid port" };
      }
    }
    return { rawHost };
  }

  if (rawAuthority.includes("[") || rawAuthority.includes("]")) {
    return { error: "Invalid base URL: invalid host" };
  }

  const colonIdx = rawAuthority.indexOf(":");
  if (colonIdx !== -1) {
    if (rawAuthority.indexOf(":", colonIdx + 1) !== -1) {
      return { error: "Invalid base URL: invalid host" };
    }
    const rawHost = rawAuthority.slice(0, colonIdx);
    const rawPort = rawAuthority.slice(colonIdx + 1);
    if (!/^\d+$/.test(rawPort)) {
      return { error: "Invalid base URL: invalid port" };
    }
    const port = Number(rawPort);
    if (port < 1 || port > 65535 || String(port) !== rawPort) {
      return { error: "Invalid base URL: invalid port" };
    }
    return { rawHost };
  }

  return { rawHost: rawAuthority };
}

/**
 * Validate and normalize a provider-node base URL.
 * - Requires explicit http:// or https:// protocol
 * - Rejects whitespace, control characters, backslashes, credentials, query/hash
 * - Rejects inputs that cause WHATWG URL parsing to rewrite the host
 * - Strips trailing slashes safely and removes redundant endpoint suffixes
 */
export function validateAndNormalizeBaseUrl(rawUrl, { nodeType } = {}) {
  if (typeof rawUrl !== "string") {
    return { valid: false, error: "Base URL must be a string" };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, error: "Base URL is required" };
  }

  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    return { valid: false, error: "Invalid base URL: whitespace and control characters are not allowed" };
  }

  if (trimmed.includes("\\")) {
    return { valid: false, error: "Invalid base URL: backslashes are not allowed" };
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    return { valid: false, error: "Invalid base URL: must start with http:// or https://" };
  }

  const withoutScheme = trimmed.replace(/^https?:\/\//i, "");
  const authorityEnd = withoutScheme.search(/[/?#]/);
  const rawAuthority = authorityEnd === -1 ? withoutScheme : withoutScheme.slice(0, authorityEnd);

  const authority = parseAuthority(rawAuthority);
  if (authority.error) {
    return { valid: false, error: authority.error };
  }

  if (!isValidHostSyntax(authority.rawHost)) {
    return { valid: false, error: "Invalid base URL: invalid host" };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Invalid URL format" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, error: "Invalid base URL: only http and https protocols are supported" };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: "Invalid base URL: credentials are not allowed in the URL" };
  }

  if (parsed.hostname.toLowerCase() !== authority.rawHost.toLowerCase()) {
    return { valid: false, error: "Invalid base URL: host cannot be rewritten or ambiguous" };
  }

  if (parsed.search || parsed.hash) {
    return { valid: false, error: "Invalid base URL: query strings and fragments are not allowed" };
  }

  let normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, "");

  if (nodeType === "anthropic-compatible" && normalized.endsWith("/messages")) {
    normalized = normalized.slice(0, -"/messages".length).replace(/\/+$/, "");
  } else if (nodeType === "custom-embedding" && normalized.endsWith("/embeddings")) {
    normalized = normalized.slice(0, -"/embeddings".length).replace(/\/+$/, "");
  }

  return { valid: true, baseUrl: normalized };
}

export function validateProviderNodeType(type, { allowOmitted = true } = {}) {
  if (type === undefined || type === null) {
    return allowOmitted
      ? { valid: true, type: "openai-compatible" }
      : { valid: false, error: "Invalid provider node type" };
  }
  if (typeof type !== "string" || !VALID_PROVIDER_NODE_TYPES.includes(type)) {
    return { valid: false, error: "Invalid provider node type" };
  }
  return { valid: true, type };
}

export function validateProviderNodeApiType(nodeType, apiType, { requiredForOpenAI = true } = {}) {
  if (nodeType === "openai-compatible") {
    if ((apiType === undefined || apiType === null) && !requiredForOpenAI) {
      return { valid: true, apiType: undefined };
    }
    if (typeof apiType !== "string" || !VALID_OPENAI_API_TYPES.includes(apiType)) {
      return { valid: false, error: "Invalid OpenAI compatible API type" };
    }
    return { valid: true, apiType };
  }

  if (nodeType === "anthropic-compatible") {
    if (apiType === undefined || apiType === null) {
      return { valid: true, apiType: undefined };
    }
    if (typeof apiType !== "string" || !VALID_ANTHROPIC_API_TYPES.includes(apiType)) {
      return { valid: false, error: "Invalid Anthropic compatible API type" };
    }
    return { valid: true, apiType };
  }

  if (apiType !== undefined && apiType !== null) {
    return { valid: false, error: "API type is not supported for this provider node type" };
  }

  return { valid: true, apiType: undefined };
}

/**
 * Scrub known secret strings and Bearer tokens from error text before returning or logging.
 */
export function redactSecrets(text, secrets = []) {
  if (typeof text !== "string" || !text) return "";
  let sanitized = text.replace(/Bearer\s+[A-Za-z0-9._\-~+/=]+/gi, "Bearer [REDACTED]");
  for (const secret of secrets) {
    if (typeof secret === "string") {
      const trimmed = secret.trim();
      if (trimmed.length >= 3) {
        sanitized = sanitized.split(trimmed).join("[REDACTED]");
      }
    }
  }
  return sanitized;
}
