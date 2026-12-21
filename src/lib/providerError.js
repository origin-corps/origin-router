const SAFE_ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * Return only stable, non-message metadata for provider error logs.
 * Error messages and stacks may contain request payloads or credentials.
 */
export function toSafeProviderErrorDetails(error) {
  const details = {};
  if (typeof error?.name === "string" && SAFE_ERROR_NAME.test(error.name)) {
    details.name = error.name;
  }
  if (typeof error?.code === "string" && SAFE_ERROR_CODE.test(error.code)) {
    details.code = error.code;
  }
  if (Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599) {
    details.status = error.status;
  }
  return details;
}
