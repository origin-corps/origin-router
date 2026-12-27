const AWS_WRITE_ONLY_CREDENTIAL_FIELDS = ["accessKeyId", "awsAccessKeyId", "sessionToken"];

/**
 * Merge AWS connection edits without erasing credentials hidden from API responses.
 * Blank strings mean unchanged; null is the explicit clear operation.
 */
export function mergeAwsProviderSpecificData(existing = {}, incoming = {}) {
  const merged = { ...existing, ...incoming };

  for (const field of AWS_WRITE_ONLY_CREDENTIAL_FIELDS) {
    if (incoming[field] === "") {
      if (Object.prototype.hasOwnProperty.call(existing, field)) {
        merged[field] = existing[field];
      } else {
        delete merged[field];
      }
    } else if (incoming[field] === null) {
      delete merged[field];
    }
  }

  return merged;
}
