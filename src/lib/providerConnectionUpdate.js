const AWS_WRITE_ONLY_CREDENTIAL_FIELDS = ["accessKeyId", "awsAccessKeyId", "sessionToken"];

/**
 * Merge AWS connection edits without erasing credentials hidden from API responses.
 * Blank fields mean unchanged; null is the explicit clear operation.
 */
export function mergeAwsProviderSpecificData(existing = {}, incoming = {}) {
  const merged = { ...existing, ...incoming };

  for (const field of AWS_WRITE_ONLY_CREDENTIAL_FIELDS) {
    if (incoming[field] === "" || incoming[field] === null) {
      delete merged[field];
    }
  }

  return merged;
}
