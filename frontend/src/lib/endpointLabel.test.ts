import { describe, expect, it } from "vitest";
import { endpointLabel } from "./endpointLabel";

describe("endpointLabel", () => {
  it("uses the name when there is one", () => {
    expect(endpointLabel({ name: "Stripe prod", slug: "AbC123xyz_example" })).toBe("Stripe prod");
  });

  it("falls back to the start of the slug", () => {
    expect(endpointLabel({ name: null, slug: "AbC123xyz_example" })).toBe("AbC123xyz_ex");
  });

  it("treats a blank name as no name", () => {
    expect(endpointLabel({ name: "   ", slug: "AbC123xyz_example" })).toBe("AbC123xyz_ex");
  });

  it("copes with a short slug", () => {
    expect(endpointLabel({ name: null, slug: "short" })).toBe("short");
  });
});