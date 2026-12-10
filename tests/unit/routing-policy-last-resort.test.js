import { describe, it, expect } from "vitest";

import { resolveComboLastResort, resolveRoutingPolicy } from "../../src/lib/routingPolicy.js";

describe("per-combo last-resort resolution (Combos page toggle)", () => {
  it("combo passthrough wins over a global respond", () => {
    expect(resolveComboLastResort("passthrough", "respond")).toBe("passthrough");
  });

  it("combo respond wins over a global passthrough", () => {
    expect(resolveComboLastResort("respond", "passthrough")).toBe("respond");
  });

  it("unset or invalid combo values inherit the global policy", () => {
    expect(resolveComboLastResort(undefined, "passthrough")).toBe("passthrough");
    expect(resolveComboLastResort("", "passthrough")).toBe("passthrough");
    expect(resolveComboLastResort("bogus", "passthrough")).toBe("passthrough");
    expect(resolveComboLastResort(undefined, "respond")).toBe("respond");
    expect(resolveComboLastResort(undefined, undefined)).toBe("respond");
  });

  it("the global policy itself stays validated", () => {
    expect(resolveRoutingPolicy({}).lastResort).toBe("respond");
    expect(resolveRoutingPolicy({ routingPolicy: { lastResort: "passthrough" } }).lastResort).toBe("passthrough");
    expect(resolveRoutingPolicy({ routingPolicy: { lastResort: "bogus" } }).lastResort).toBe("respond");
  });
});
