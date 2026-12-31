import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ConnectionStatus, { validationState } from "../../src/app/(dashboard)/dashboard/providers/[id]/ConnectionStatus.jsx";

const render = (props) => renderToStaticMarkup(createElement(ConnectionStatus, { ready: true, ...props }));

describe("single credential validation", () => {
  it("announces missing settings and testing instead of a stale success", () => {
    const missing = render({ ready: false, result: "connected" });
    expect(missing).toContain('role="status"');
    expect(missing).toContain("Not configured");
    expect(render({ testing: true, result: "connected" })).toContain("Testing connection");
    expect(render({})).toContain("Ready to check");
  });

  it.each([
    [200, { valid: true }, "Connected"],
    [200, { valid: false, error: "Invalid API key" }, "Invalid credentials"],
    [401, null, "Invalid credentials"],
    [403, null, "Invalid credentials"],
    [429, null, "temporarily unavailable"],
    [503, { valid: true }, "temporarily unavailable"],
    [200, { valid: false, error: "timeout: synthetic-secret" }, "temporarily unavailable"],
    [200, null, "temporarily unavailable"],
  ])("renders safe feedback for response %i %j", (status, data, message) => {
    const result = validationState({ status, ok: status === 200 }, data);
    const html = render({ result });
    expect(html).toContain(message);
    expect(html).not.toContain("synthetic-secret");
  });
});
