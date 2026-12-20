import { describe, expect, it } from "vitest";
import {
  MAX_REQUESTS,
  MAX_TOTAL_BYTES,
  REDACTED,
  buildCurlScript,
  buildJsonExport,
  encodeBody,
  exportFilename,
  mapLimit,
  parseTarget,
  planExport,
  redactHeaders,
  type ExportItem,
  type ExportOptions,
} from "./exporter";
import type { HookEvent } from "./types";

const enc = new TextEncoder();
const AT = new Date("2026-12-19T10:30:00Z");
const SAFE: ExportOptions = { redactSecrets: true, includeIps: false };

const ev = (o: Partial<HookEvent> = {}): HookEvent => ({
  id: 1,
  method: "POST",
  path: "/hook",
  query_string: null,
  headers: [],
  body_preview: "",
  body_truncated: false,
  response_status: 200,
  pinned: false,
  received_at: "2026-12-19T10:00:00Z",
  source_ip: "10.0.0.1",
  body_size: 0,
  content_type: "application/json",
  ...o,
});

const item = (o: Partial<HookEvent>, body: Uint8Array | string = ""): ExportItem => ({
  event: ev(o),
  body: typeof body === "string" ? enc.encode(body) : body,
});

describe("redactHeaders", () => {
  const headers: [string, string][] = [
    ["Authorization", "Bearer abc"],
    ["Cookie", "sid=1"],
    ["X-Api-Key", "k"],
    ["X-GitHub-Token", "t"],
    ["X-Amz-Security-Token", "t"],
    ["Stripe-Signature", "t=1,v1=abc"],
    ["Content-Type", "application/json"],
    ["X-Forwarded-For", "203.0.113.9"],
  ];
  const named = (rows: [string, string][]) => Object.fromEntries(rows);

  it("hides secrets and IPs by default", () => {
    expect(named(redactHeaders(headers, SAFE))).toEqual({
      Authorization: REDACTED,
      Cookie: REDACTED,
      "X-Api-Key": REDACTED,
      "X-GitHub-Token": REDACTED,
      "X-Amz-Security-Token": REDACTED,
      "Stripe-Signature": "t=1,v1=abc",
      "Content-Type": "application/json",
      "X-Forwarded-For": REDACTED,
    });
  });

  it("keeps everything when asked to", () => {
    const out = redactHeaders(headers, { redactSecrets: false, includeIps: true });
    expect(out).toEqual(headers);
  });

  it("treats the two options separately", () => {
    const out = named(redactHeaders(headers, { redactSecrets: false, includeIps: false }));
    expect(out.Authorization).toBe("Bearer abc");
    expect(out["X-Forwarded-For"]).toBe(REDACTED);
  });

  it("keeps duplicate headers and their order", () => {
    const dup: [string, string][] = [
      ["X-Test", "one"],
      ["X-Test", "two"],
    ];
    expect(redactHeaders(dup, SAFE)).toEqual(dup);
  });
});

describe("encodeBody", () => {
  it("keeps clean text as text", () => {
    expect(encodeBody(enc.encode('{"a":1}'))).toEqual({ encoding: "utf8", data: '{"a":1}' });
  });

  it("keeps unicode and CRLF text as text", () => {
    const body = "₹ नमस्ते\r\nline2";
    expect(encodeBody(enc.encode(body))).toEqual({ encoding: "utf8", data: body });
  });

  it("treats an empty body as empty text", () => {
    expect(encodeBody(new Uint8Array())).toEqual({ encoding: "utf8", data: "" });
  });

  it("uses base64 for bytes that are not valid text", () => {
    expect(encodeBody(new Uint8Array([0, 1, 2, 255]))).toEqual({
      encoding: "base64",
      data: "AAEC/w==",
    });
  });

  it("uses base64 for text that holds control characters", () => {
    expect(encodeBody(new Uint8Array([97, 7, 98])).encoding).toBe("base64");
  });

  it("round-trips large binary bodies", () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    const out = encodeBody(bytes);
    expect(out.encoding).toBe("base64");
    const back = Uint8Array.from(atob(out.data), (c) => c.charCodeAt(0));
    expect(back).toEqual(bytes);
  });
});

describe("buildJsonExport", () => {
  const items = [
    item(
      {
        id: 7,
        path: "/b",
        headers: [
          ["Authorization", "Bearer abc"],
          ["X-Forwarded-For", "203.0.113.9"],
          ["Content-Type", "application/json"],
        ],
        body_size: 7,
      },
      '{"a":1}',
    ),
    item({ id: 3, path: "/a", response_status: 503, pinned: false }, new Uint8Array([0, 1, 2, 255])),
  ];

  it("writes a well-formed document, oldest first, without the capture URL", () => {
    const text = buildJsonExport(items, SAFE, { endpointName: "Stripe prod", exportedAt: AT });
    const doc = JSON.parse(text);

    expect(doc).toMatchObject({
      format: "hookreplay-export",
      version: 1,
      exported_at: "2026-12-19T10:30:00.000Z",
      endpoint: { name: "Stripe prod" },
      count: 2,
    });
    expect(doc.requests.map((r: { id: number }) => r.id)).toEqual([3, 7]);
    expect(text).not.toContain("slug");
  });

  it("redacts headers and leaves out IPs by default", () => {
    const doc = JSON.parse(buildJsonExport(items, SAFE, { endpointName: null, exportedAt: AT }));
    const second = doc.requests[1];
    expect(second.headers).toContainEqual(["Authorization", REDACTED]);
    expect(second.headers).toContainEqual(["X-Forwarded-For", REDACTED]);
    expect(second.headers).toContainEqual(["Content-Type", "application/json"]);
    expect(second).not.toHaveProperty("source_ip");
    expect(doc.options).toEqual({ secret_headers_redacted: true, source_ips_included: false });
  });

  it("includes source IPs when asked", () => {
    const doc = JSON.parse(
      buildJsonExport(items, { redactSecrets: true, includeIps: true }, { endpointName: null, exportedAt: AT }),
    );
    expect(doc.requests[0].source_ip).toBe("10.0.0.1");
  });

  it("encodes bodies and records what the endpoint answered", () => {
    const doc = JSON.parse(buildJsonExport(items, SAFE, { endpointName: null, exportedAt: AT }));
    expect(doc.requests[0].body).toEqual({ encoding: "base64", data: "AAEC/w==" });
    expect(doc.requests[0].answered_with).toBe(503);
    expect(doc.requests[1].body).toEqual({ encoding: "utf8", data: '{"a":1}' });
    expect(doc.requests[1].body_size).toBe(7);
  });
});

describe("parseTarget", () => {
  it("accepts and normalises http and https URLs", () => {
    expect(parseTarget("  https://app.example.com/webhook  ")).toBe("https://app.example.com/webhook");
    expect(parseTarget("http://localhost:9000/hook")).toBe("http://localhost:9000/hook");
  });

  it.each(["not a url", "", "javascript:alert(1)", "file:///etc/passwd", "ftp://x.com/"])(
    "rejects %j",
    (bad) => {
      expect(() => parseTarget(bad)).toThrow();
    },
  );
});

describe("buildCurlScript", () => {
  const URL = "https://app.example.com/webhook";

  it("writes one command per request, oldest first", () => {
    const script = buildCurlScript(
      [item({ id: 7 }, "second"), item({ id: 3 }, "first")],
      URL,
      SAFE,
      { exportedAt: AT },
    );
    expect(script.startsWith("#!/usr/bin/env bash\n")).toBe(true);
    expect(script.endsWith("\n")).toBe(true);
    expect(script.match(/^curl /gm)).toHaveLength(2);
    expect(script.indexOf("#3 ")).toBeLessThan(script.indexOf("#7 "));
    expect(script).toContain("curl -X POST 'https://app.example.com/webhook'");
    expect(script).toContain("--data-binary 'first'");
  });

  it("redacts sensitive headers and says so", () => {
    const script = buildCurlScript(
      [item({ headers: [["Authorization", "Bearer abc"]] }, "x")],
      URL,
      SAFE,
      { exportedAt: AT },
    );
    expect(script).not.toContain("Bearer abc");
    expect(script).toContain(`'Authorization: ${REDACTED}'`);
    expect(script).toContain("Put real values back");
  });

  it("rebuilds binary bodies from base64", () => {
    const script = buildCurlScript([item({}, new Uint8Array([0, 1, 2, 255]))], URL, SAFE, {
      exportedAt: AT,
    });
    expect(script).toContain("echo 'AAEC/w==' | base64 -d | curl -X POST");
  });

  it("cannot be talked into running extra commands through a request path", () => {
    const script = buildCurlScript(
      [item({ path: "/a\necho pwned\r\n; rm -rf ~" }, "x")],
      URL,
      SAFE,
      { exportedAt: AT },
    );
    expect(script.split("\n").some((line) => line.startsWith("echo pwned"))).toBe(false);
    expect(script.split("\n").some((line) => line.startsWith("; rm"))).toBe(false);
    expect(script).toContain("# #1 POST /a echo pwned ; rm -rf ~");
  });

  it("skips requests with an unusual method", () => {
    const script = buildCurlScript([item({ method: "POST;rm -rf /" }, "x")], URL, SAFE, {
      exportedAt: AT,
    });
    expect(script).toContain("skipped");
    expect(script).not.toContain("curl -X POST;");
    expect(script.match(/^curl /gm)).toBeNull();
  });

  it("rejects an unsafe target", () => {
    expect(() => buildCurlScript([], "javascript:alert(1)", SAFE, { exportedAt: AT })).toThrow();
    expect(() => buildCurlScript([], "not a url", SAFE, { exportedAt: AT })).toThrow();
  });

  it("handles an empty export", () => {
    const script = buildCurlScript([], URL, SAFE, { exportedAt: AT });
    expect(script).toContain("# 0 requests");
    expect(script.match(/^curl /gm)).toBeNull();
  });
});

describe("exportFilename", () => {
  it("turns a name into a safe file name with a timestamp", () => {
    expect(exportFilename("Stripe prod / test!", "json", AT)).toBe(
      "hookreplay-stripe-prod-test-20261219-1030.json",
    );
  });

  it("uses a generic name when there is none, or nothing usable is left", () => {
    expect(exportFilename(null, "sh", AT)).toBe("hookreplay-endpoint-20261219-1030.sh");
    expect(exportFilename("🎉🎉", "json", AT)).toBe("hookreplay-endpoint-20261219-1030.json");
    expect(exportFilename("../../etc/passwd", "json", AT)).toBe("hookreplay-etc-passwd-20261219-1030.json");
  });

  it("caps the length of the name", () => {
    expect(exportFilename("a".repeat(100), "json", AT)).toMatch(/^hookreplay-a{40}-\d{8}-\d{4}\.json$/);
  });
});

describe("planExport", () => {
  it("orders oldest first and reports sizes", () => {
    const plan = planExport([ev({ id: 5, body_size: 10 }), ev({ id: 2, body_size: 5 })]);
    expect(plan.events.map((e) => e.id)).toEqual([2, 5]);
    expect(plan.totalBytes).toBe(15);
    expect(plan.truncatedFrom).toBeNull();
    expect(plan.tooLarge).toBe(false);
  });

  it("keeps the newest requests when there are too many", () => {
    const many = Array.from({ length: 250 }, (_, i) => ev({ id: i + 1, body_size: 1 }));
    const plan = planExport(many);
    expect(plan.events).toHaveLength(MAX_REQUESTS);
    expect(plan.events[0].id).toBe(51);
    expect(plan.events[plan.events.length - 1].id).toBe(250);
    expect(plan.truncatedFrom).toBe(250);
  });

  it("flags bodies that add up to too much", () => {
    expect(planExport([ev({ body_size: MAX_TOTAL_BYTES + 1 })]).tooLarge).toBe(true);
    expect(planExport([ev({ body_size: MAX_TOTAL_BYTES })]).tooLarge).toBe(false);
  });

  it("copes with nothing to export", () => {
    expect(planExport([])).toMatchObject({ events: [], totalBytes: 0, tooLarge: false });
  });
});

describe("mapLimit", () => {
  it("keeps result order and never exceeds the limit", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60, 70]);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("stops starting new work when told to", async () => {
    let stop = false;
    const started: number[] = [];
    await mapLimit(
      [1, 2, 3, 4, 5, 6],
      1,
      async (n) => {
        started.push(n);
        if (n === 2) stop = true;
        return n;
      },
      () => stop,
    );
    expect(started).toEqual([1, 2]);
  });

  it("fails fast and starts nothing new after an error", async () => {
    const started: number[] = [];
    await expect(
      mapLimit([1, 2, 3, 4], 1, async (n) => {
        started.push(n);
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
    expect(started).toEqual([1, 2]);
  });

  it("handles an empty list", async () => {
    expect(await mapLimit([], 4, async (n: number) => n)).toEqual([]);
  });
});