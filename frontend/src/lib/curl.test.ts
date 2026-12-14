import { describe, expect, it } from "vitest";
import { shellQuote, toCurl } from "./curl";

const enc = new TextEncoder();
const URL = "https://app.example.com/webhook";

describe("shellQuote", () => {
  it("wraps a value in single quotes", () => {
    expect(shellQuote("abc")).toBe("'abc'");
  });

  it("escapes embedded single quotes", () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });

  it("keeps command substitution inert", () => {
    expect(shellQuote("$(rm -rf /) `id`")).toBe("'$(rm -rf /) `id`'");
  });
});

describe("toCurl", () => {
  it("builds a request with headers and an exact body", () => {
    const out = toCurl({
      method: "post",
      url: URL,
      headers: [["Content-Type", "application/json"]],
      body: enc.encode('{"a":   1}'),
    });
    expect(out).toBe(
      [
        "curl -X POST 'https://app.example.com/webhook' \\",
        "  -H 'Content-Type: application/json' \\",
        "  --data-binary '{\"a\":   1}'",
      ].join("\n"),
    );
  });

  it("drops headers curl sets itself", () => {
    const out = toCurl({
      method: "POST",
      url: URL,
      headers: [
        ["Host", "x"],
        ["Content-Length", "5"],
        ["Connection", "close"],
        ["X-Keep", "1"],
      ],
      body: enc.encode("hello"),
    });
    expect(out).not.toMatch(/Host|Content-Length|Connection/);
    expect(out).toContain("-H 'X-Keep: 1'");
  });

  it("sends no body flag for an empty body", () => {
    const out = toCurl({ method: "GET", url: URL, headers: [], body: new Uint8Array() });
    expect(out).toBe("curl -X GET 'https://app.example.com/webhook'");
  });

  it("suppresses curl's default content type when the original had none", () => {
    const out = toCurl({ method: "POST", url: URL, headers: [], body: enc.encode("x") });
    expect(out).toContain("-H 'Content-Type:'");
  });

  it("quotes single quotes inside the body", () => {
    const out = toCurl({ method: "POST", url: URL, headers: [], body: enc.encode("it's") });
    expect(out).toContain(`--data-binary 'it'\\''s'`);
  });

  it("keeps unicode text readable", () => {
    const out = toCurl({ method: "POST", url: URL, headers: [], body: enc.encode("₹ नमस्ते") });
    expect(out).toContain("₹ नमस्ते");
  });

  it("rebuilds binary bodies from base64", () => {
    const out = toCurl({
      method: "POST",
      url: URL,
      headers: [],
      body: new Uint8Array([0, 1, 2, 255]),
    });
    expect(out.startsWith("echo 'AAEC/w==' | base64 -d | curl -X POST")).toBe(true);
    expect(out).toContain("--data-binary @-");
  });

  it("treats carriage returns as bytes to preserve exactly", () => {
    const out = toCurl({ method: "POST", url: URL, headers: [], body: enc.encode("a\r\nb") });
    expect(out.startsWith("echo 'YQ0KYg==' | base64 -d | ")).toBe(true);
  });

  it("uses --head for HEAD requests", () => {
    const out = toCurl({ method: "HEAD", url: URL, headers: [], body: enc.encode("ignored") });
    expect(out.startsWith("curl --head ")).toBe(true);
    expect(out).not.toContain("--data-binary");
  });
});