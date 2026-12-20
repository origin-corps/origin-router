import { describe, expect, it } from "vitest";
import { toSafeProviderErrorDetails } from "@/lib/providerError";

describe("toSafeProviderErrorDetails", () => {
  it("omits messages and stacks that may contain provider credentials", () => {
    const apiKey = "sk-test-provider-api-key-123456";
    const oauthToken = "gho_test_oauth_access_token_987654";
    const error = new Error(`Provider failed with ${apiKey} and ${oauthToken}`);
    error.code = "PROVIDER_REQUEST_FAILED";
    error.status = 502;
    error.stack = `${error.name}: ${error.message}`;

    const details = toSafeProviderErrorDetails(error);
    const serialized = JSON.stringify(details);

    expect(details).toEqual({
      name: "Error",
      code: "PROVIDER_REQUEST_FAILED",
      status: 502,
    });
    expect(serialized).not.toContain(apiKey);
    expect(serialized).not.toContain(oauthToken);
  });

  it("keeps useful safe error metadata and rejects unsafe codes", () => {
    const error = new Error("Upstream request failed");
    error.code = "token-value-must-not-be-logged";
    error.status = 503;

    expect(toSafeProviderErrorDetails(error)).toEqual({
      name: "Error",
      status: 503,
    });
  });

  it("handles non-Error values without throwing", () => {
    expect(toSafeProviderErrorDetails("sensitive provider error")).toEqual({});
    expect(toSafeProviderErrorDetails(null)).toEqual({});
  });
});
