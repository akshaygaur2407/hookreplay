import { describe, expect, it } from "vitest";
import {
  buildTargetInput,
  describeHeaders,
  hostLabel,
  originOf,
  sameOrigin,
  type HeaderRow,
} from "./targets";

const URL = "https://api.example.com/webhooks";
const row = (o: Partial<HeaderRow> = {}): HeaderRow => ({
  key: 1,
  name: "Authorization",
  originalName: null,
  value: "Bearer abc",
  ...o,
});

describe("origins", () => {
  it("compares scheme, host and port, ignoring the path and letter case", () => {
    expect(sameOrigin("https://api.example.com/a", "https://API.example.com/b")).toBe(true);
    expect(sameOrigin("https://api.example.com/a", "https://api.example.com:443/b")).toBe(true);
  });

  it("treats another scheme, port or host as a different origin", () => {
    expect(sameOrigin(URL, "http://api.example.com/webhooks")).toBe(false);
    expect(sameOrigin(URL, "https://api.example.com:8443/webhooks")).toBe(false);
    expect(sameOrigin(URL, "https://other.example.com/webhooks")).toBe(false);
  });

  it("is false when a URL is not valid", () => {
    expect(originOf("not a url")).toBeNull();
    expect(sameOrigin("not a url", "not a url")).toBe(false);
  });
});

describe("labels", () => {
  it("shows the host of a URL", () => {
    expect(hostLabel("https://api.example.com:8443/x")).toBe("api.example.com:8443");
    expect(hostLabel("nonsense")).toBe("nonsense");
  });

  it("describes a target's headers", () => {
    expect(describeHeaders({ headers: [], unreadable: false })).toBe("No custom headers");
    expect(describeHeaders({ headers: [{ name: "Authorization" }, { name: "X-Api-Key" }], unreadable: false })).toBe(
      "Sends Authorization, X-Api-Key",
    );
    expect(describeHeaders({ headers: [], unreadable: true })).toMatch(/can't be read/);
  });
});

describe("buildTargetInput", () => {
  const saved = { url: URL };

  it("tidies the name and builds the request", () => {
    const r = buildTargetInput({ name: "  My   server ", url: ` ${URL} `, rows: [row({ value: " Bearer abc " })] }, null);
    expect(r).toEqual({
      ok: true,
      input: {
        name: "My server",
        url: URL,
        headers: [{ name: "Authorization", value: "Bearer abc" }],
      },
    });
  });

  it("allows a target with no headers", () => {
    const r = buildTargetInput({ name: "Plain", url: URL, rows: [] }, null);
    expect(r).toMatchObject({ ok: true, input: { headers: [] } });
  });

  it("keeps a saved value when its row is left empty", () => {
    const r = buildTargetInput(
      { name: "T", url: URL, rows: [row({ originalName: "Authorization", value: "" })] },
      saved,
    );
    expect(r).toMatchObject({ ok: true, input: { headers: [{ name: "Authorization", value: null }] } });
  });

  it("matches a saved header by name in any letter case", () => {
    const r = buildTargetInput(
      { name: "T", url: URL, rows: [row({ name: "authorization", originalName: "Authorization", value: "" })] },
      saved,
    );
    expect(r.ok).toBe(true);
  });

  it("refuses to keep a saved value after the URL points elsewhere", () => {
    const r = buildTargetInput(
      {
        name: "T",
        url: "https://other.example.com/hook",
        rows: [row({ originalName: "Authorization", value: "" })],
      },
      saved,
    );
    expect(r).toEqual({ ok: false, error: expect.stringContaining("again") });
  });

  it("accepts a new value after the URL moved", () => {
    const r = buildTargetInput(
      {
        name: "T",
        url: "https://other.example.com/hook",
        rows: [row({ originalName: "Authorization", value: "Bearer new" })],
      },
      saved,
    );
    expect(r.ok).toBe(true);
  });

  it("needs a value for a new header, and for a renamed one", () => {
    const fresh = buildTargetInput({ name: "T", url: URL, rows: [row({ value: "" })] }, saved);
    expect(fresh).toEqual({ ok: false, error: expect.stringContaining("Enter a value") });

    const renamed = buildTargetInput(
      { name: "T", url: URL, rows: [row({ name: "X-Renamed", originalName: "Authorization", value: "" })] },
      saved,
    );
    expect(renamed).toEqual({ ok: false, error: expect.stringContaining("Enter a value") });
  });

  it("rejects the same header twice, in any letter case", () => {
    const r = buildTargetInput(
      { name: "T", url: URL, rows: [row({ key: 1 }), row({ key: 2, name: "AUTHORIZATION" })] },
      null,
    );
    expect(r).toEqual({ ok: false, error: expect.stringContaining("twice") });
  });

  it.each([
    [{ name: "", url: URL }, /name/i],
    [{ name: "T", url: "" }, /URL/],
    [{ name: "T", url: "api.example.com/hook" }, /full URL/],
    [{ name: "x".repeat(61), url: URL }, /60/],
  ])("rejects an invalid form %j", (form, pattern) => {
    const r = buildTargetInput({ ...form, rows: [] }, null);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(pattern) });
  });

  it("refuses names the server manages", () => {
    const r = buildTargetInput({ name: "T", url: URL, rows: [row({ name: "Host" })] }, null);
    expect(r).toEqual({ ok: false, error: expect.stringContaining("managed automatically") });
  });

  it("refuses more than ten headers", () => {
    const rows = Array.from({ length: 11 }, (_, i) => row({ key: i, name: `X-H${i}` }));
    expect(buildTargetInput({ name: "T", url: URL, rows }, null)).toEqual({
      ok: false,
      error: expect.stringContaining("up to 10"),
    });
  });
});