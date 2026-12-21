import { describe, expect, it } from "vitest";
import { validateHeaderName, validateHeaderValue } from "./headers";

describe("validateHeaderName", () => {
  it.each(["Authorization", "X-Api-Key", "x_custom.name", "A", "  X-Padded  "])("accepts %j", (name) => {
    expect(validateHeaderName(name)).toBeNull();
  });

  it.each(["", "   ", "Bad Name", "X:Y", "naïve", "a".repeat(65)])("rejects %j", (name) => {
    expect(validateHeaderName(name)).toEqual(expect.any(String));
  });

  it.each([
    "Host",
    "content-length",
    "Transfer-Encoding",
    "Connection",
    "Proxy-Authorization",
    "X-HookReplay-Forwarded",
    "x-hookreplay-event-id",
  ])("refuses %s because it is managed automatically", (name) => {
    expect(validateHeaderName(name)).toMatch(/managed automatically/);
  });
});

describe("validateHeaderValue", () => {
  it.each(["Bearer abc.def-123", "value with spaces", "tab\tinside", "  padded  "])("accepts %j", (value) => {
    expect(validateHeaderValue("X-A", value)).toBeNull();
  });

  it.each(["", "   ", "line\nbreak", "carriage\rreturn", "café", "x".repeat(2001), "\u0000"])(
    "rejects %j",
    (value) => {
      expect(validateHeaderValue("X-A", value)).toEqual(expect.any(String));
    },
  );

  it("names the header in its message", () => {
    expect(validateHeaderValue("X-Api-Key", "")).toContain("X-Api-Key");
  });
});