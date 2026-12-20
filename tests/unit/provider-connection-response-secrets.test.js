import { describe, expect, it } from "vitest";
import { toProviderConnectionResponse } from "@/lib/providerConnectionResponse";

describe("provider connection response credential redaction", () => {
  it("removes API-key and OAuth credential fields from responses", () => {
    const apiKey = "sk-test-api-key-never-return";
    const accessToken = "gho_test_oauth-access-token";
    const refreshToken = "refresh-token-never-return";
    const idToken = "id-token-never-return";

    const response = toProviderConnectionResponse({
      id: "connection-1",
      provider: "openai",
      name: "Test connection",
      apiKey,
      accessToken,
      refreshToken,
      idToken,
      authType: "oauth",
      testStatus: "connected",
    });

    expect(response).toMatchObject({
      id: "connection-1",
      provider: "openai",
      name: "Test connection",
      authType: "oauth",
      testStatus: "connected",
    });
    const serialized = JSON.stringify(response);
    for (const secret of [apiKey, accessToken, refreshToken, idToken]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("preserves non-sensitive connection diagnostics", () => {
    const response = toProviderConnectionResponse({
      id: "connection-2",
      provider: "openai",
      testStatus: "failed",
      lastError: "Provider returned HTTP 429",
      lastErrorAt: "2026-12-20T10:00:00.000Z",
    });

    expect(response).toMatchObject({
      id: "connection-2",
      testStatus: "failed",
      lastError: "Provider returned HTTP 429",
      lastErrorAt: "2026-12-20T10:00:00.000Z",
    });
  });
});
