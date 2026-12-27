import { describe, expect, it } from "vitest";
import { mergeAwsProviderSpecificData } from "@/lib/providerConnectionUpdate";

describe("mergeAwsProviderSpecificData", () => {
  it("preserves hidden access-key IDs and session tokens when blank fields are submitted", () => {
    const existing = {
      profile: "production",
      region: "us-east-1",
      accessKeyId: "AKIA_TEST_SAVED_ID",
      awsAccessKeyId: "AKIA_TEST_SAVED_ALIAS",
      sessionToken: "aws-session-token-test",
    };

    expect(mergeAwsProviderSpecificData(existing, {
      profile: "production",
      region: "us-west-2",
      accessKeyId: "",
      awsAccessKeyId: "",
      sessionToken: "",
    })).toEqual({
      profile: "production",
      region: "us-west-2",
      accessKeyId: "AKIA_TEST_SAVED_ID",
      awsAccessKeyId: "AKIA_TEST_SAVED_ALIAS",
      sessionToken: "aws-session-token-test",
    });
  });

  it("allows explicit replacement of hidden AWS credential fields", () => {
    const result = mergeAwsProviderSpecificData(
      { accessKeyId: "AKIA_TEST_OLD", sessionToken: "old-session" },
      { accessKeyId: "AKIA_TEST_NEW", sessionToken: "new-session" },
    );

    expect(result).toEqual({
      accessKeyId: "AKIA_TEST_NEW",
      sessionToken: "new-session",
    });
  });

  it("allows explicit clearing with null without changing unrelated settings", () => {
    const result = mergeAwsProviderSpecificData(
      { profile: "production", region: "us-east-1", accessKeyId: "AKIA_TEST_SAVED", sessionToken: "saved-session" },
      { profile: "", region: "us-west-2", accessKeyId: null, sessionToken: null },
    );

    expect(result).toEqual({ profile: "", region: "us-west-2" });
  });
});
