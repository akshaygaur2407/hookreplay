import { describe, expect, it } from "vitest";
import { validateNewPassword } from "./password";

describe("validateNewPassword", () => {
  it("accepts a valid change", () => {
    expect(validateNewPassword("old-password", "new-password-1", "new-password-1")).toBeNull();
  });

  it("rejects a password that is too short", () => {
    expect(validateNewPassword("old-password", "short", "short")).toMatch(/at least 8/);
  });

  it("rejects a password that is too long", () => {
    const long = "x".repeat(129);
    expect(validateNewPassword("old-password", long, long)).toMatch(/at most 128/);
  });

  it("rejects the same password as before", () => {
    expect(validateNewPassword("same-password", "same-password", "same-password")).toMatch(/different/);
  });

  it("rejects a mismatched confirmation", () => {
    expect(validateNewPassword("old-password", "new-password-1", "new-password-2")).toMatch(/match/);
  });
});