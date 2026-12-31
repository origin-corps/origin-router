import React from "react";

export function validationState(response, data) {
  if (response.status === 401 || response.status === 403) return "invalid";
  if (!response.ok) return "unavailable";
  if (data?.valid === true) return "connected";
  // Some providers return upstream error text even on HTTP 200. Never render it.
  if (data?.valid === false && /^Invalid (API key|API token|credentials)/i.test(data.error || "")) {
    return "invalid";
  }
  return "unavailable";
}

export default function ConnectionStatus({ ready, testing, result }) {
  const state = testing ? "testing" : !ready ? "missing" : result;
  const messages = {
    missing: "Not configured. Enter the required credentials and provider settings.",
    testing: "Testing connection…",
    connected: "Connected.",
    invalid: "Invalid credentials or settings. Check the values and try again.",
    unavailable: "Validation temporarily unavailable. Retry the check in a moment.",
  };
  return (
    <p role="status" className="text-xs text-text-muted">
      {messages[state] || "Ready to check."}
    </p>
  );
}
