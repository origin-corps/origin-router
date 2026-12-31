import { describe, expect, it } from "vitest";
import {
  redactProviderConnectionValue,
  toProviderConnectionResponse,
} from "@/lib/providerConnectionResponse";

describe("provider connection response credential redaction", () => {
  it("removes top-level API-key and OAuth credential fields", () => {
    const apiKey = "sk-test-api-key-never-return";
    const accessToken = "gho_test_oauth-access-token";
    const refreshToken = "refresh-token-never-return";
    const idToken = "id-token-never-return";
    const response = toProviderConnectionResponse({
      id: "connection-1", provider: "openai", name: "Test connection",
      apiKey, accessToken, refreshToken, idToken,
      authType: "oauth", testStatus: "connected",
    });
    expect(response).toMatchObject({
      id: "connection-1", provider: "openai", name: "Test connection",
      authType: "oauth", testStatus: "connected",
    });
    const serialized = JSON.stringify(response);
    for (const secret of [apiKey, accessToken, refreshToken, idToken]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("removes nested credential fields and redacts their values in diagnostics", () => {
    const apiKey = "sk-test-nested-provider-key";
    const oauthSecret = "oauth-client-secret-test";
    const sessionToken = "aws-session-token-test";
    const awsAccessKeyId = "AKIA_TEST_ACCESS_KEY_ID";
    const nestedCredential = "nested-credential-object-secret";
    const connection = {
      id: "connection-3", provider: "custom", apiKey,
      providerSpecificData: {
        region: "us-east-1",
        auth: { client_secret: oauthSecret, sessionToken, awsAccessKeyId, label: "configured" },
        credentials: { value: nestedCredential },
      },
      lastError: `Provider rejected ${apiKey}; OAuth detail ${oauthSecret}; AWS ${sessionToken}; nested ${nestedCredential}`,
    };
    const response = toProviderConnectionResponse(connection);
    const serialized = JSON.stringify(response);
    expect(response.providerSpecificData).toEqual({
      region: "us-east-1", auth: { label: "configured" },
    });
    expect(response.lastError).toBe(
      "Provider rejected [REDACTED]; OAuth detail [REDACTED]; AWS [REDACTED]; nested [REDACTED]",
    );
    for (const secret of [apiKey, oauthSecret, sessionToken, awsAccessKeyId, nestedCredential]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("preserves non-sensitive connection diagnostics", () => {
    const response = toProviderConnectionResponse({
      id: "connection-2", provider: "openai", testStatus: "failed",
      lastError: "Provider returned HTTP 429",
      lastErrorAt: "2026-12-20T10:00:00.000Z",
    });
    expect(response).toMatchObject({
      id: "connection-2", testStatus: "failed",
      lastError: "Provider returned HTTP 429",
      lastErrorAt: "2026-12-20T10:00:00.000Z",
    });
  });

  it("redacts known credentials from standalone error diagnostics", () => {
    const apiKey = "sk-test-error-secret";
    expect(redactProviderConnectionValue({ apiKey }, `Upstream rejected ${apiKey} with HTTP 401`))
      .toBe("Upstream rejected [REDACTED] with HTTP 401");
  });
  it("preserves connection identifiers that happen to contain credential text", () => {
    const secret = "connection-secret-fragment";
    const response = toProviderConnectionResponse({
      id: `id-${secret}`,
      provider: `provider-${secret}`,
      apiKey: secret,
      authType: "apikey",
      lastError: `Rejected credential ${secret}`,
    });
    expect(response.id).toBe(`id-${secret}`);
    expect(response.provider).toBe(`provider-${secret}`);
    expect(response.authType).toBe("apikey");
    expect(response.lastError).toBe("Rejected credential [REDACTED]");
  });

  it("redacts a one-character credential as a token without corrupting identifiers or words", () => {
    const shortSecret = "a";
    const response = toProviderConnectionResponse({
      id: "connection-a",
      provider: "provider-a",
      apiKey: shortSecret,
      lastError: "Provider rejected a with HTTP 401",
    });
    expect(response.id).toBe("connection-a");
    expect(response.provider).toBe("provider-a");
    expect(response.lastError).toBe("Provider rejected [REDACTED] with HTTP 401");
    expect(JSON.stringify(response)).not.toContain('"apiKey":"a"');
  });

  it("redacts GLM token fields from provider responses and diagnostics", () => {
    const glmToken = "glm-test-token-value";
    const response = toProviderConnectionResponse({
      id: "glm-connection",
      provider: "glm",
      glmToken,
      lastError: `GLM rejected ${glmToken}`,
    });
    expect(response).not.toHaveProperty("glmToken");
    expect(response.lastError).toBe("GLM rejected [REDACTED]");
  });

  it("removes GLM OAuth credentials nested in providerSpecificData and preserves safe token metadata", () => {
    const jwt = "glm-zcode-jwt-secret-123";
    const business = "glm-zai-business-secret-456";
    const connection = {
      id: "glm-oauth-connection",
      provider: "glm",
      providerSpecificData: {
        zcodeJwtToken: jwt,
        zaiBusinessToken: business,
        tokenType: "Bearer",
        tokenExpiresIn: 3600,
      },
      lastError: `OAuth failed for ${jwt} and ${business}`,
    };
    const response = toProviderConnectionResponse(connection);
    expect(response.providerSpecificData).toEqual({ tokenType: "Bearer", tokenExpiresIn: 3600 });
    expect(response.lastError).toBe("OAuth failed for [REDACTED] and [REDACTED]");
    expect(JSON.stringify(response)).not.toContain(jwt);
    expect(JSON.stringify(response)).not.toContain(business);
  });

  it("removes provider-specific token aliases nested in providerSpecificData", () => {
    const copilotToken = "ghu_github-copilot-session-111";
    const mimoPassToken = "mimo-pass-session-222";
    const connection = {
      id: "session-connections",
      provider: "github",
      providerSpecificData: {
        copilotToken,
        mimoPassToken,
        mimoUserId: "user-77",
      },
      lastError: `Sessions rejected: ${copilotToken} / ${mimoPassToken}`,
    };
    const response = toProviderConnectionResponse(connection);
    expect(response.providerSpecificData).toEqual({ mimoUserId: "user-77" });
    expect(response.lastError).toBe("Sessions rejected: [REDACTED] / [REDACTED]");
    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain(copilotToken);
    expect(serialized).not.toContain(mimoPassToken);
  });

  it("redacts credentials embedded inside longer diagnostic values", () => {
    const secret = "provider-secret-embedded-987";
    const response = toProviderConnectionResponse({
      apiKey: secret,
      lastError: `upstream_payload_prefix${secret}suffix`,
    });
    expect(response.lastError).toBe("upstream_payload_prefix[REDACTED]suffix");
  });

  it("redacts secrets inside nested diagnostic objects", () => {
    const secret = "nested-provider-secret-654";
    const response = toProviderConnectionResponse({
      apiKey: secret,
      lastError: { details: { raw: `provider said ${secret}` }, code: "HTTP_401" },
    });
    expect(response.lastError).toEqual({
      details: { raw: "provider said [REDACTED]" },
      code: "HTTP_401",
    });
  });
});
