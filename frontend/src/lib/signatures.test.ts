import { describe, expect, it } from "vitest";
import {
  PROVIDERS,
  customProvider,
  detectProvider,
  verifySignature,
  type CustomConfig,
  type Provider,
  type VerifyResult,
} from "./signatures";

async function hmacB64(secret: string, data: string, hash = "SHA-256"): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return btoa(String.fromCharCode(...sig));
}


const enc = new TextEncoder();
const TS = 1_800_000_000; // a fixed Stripe timestamp, in seconds
const NOW = TS * 1000;

async function hmacHex(secret: string, data: string, hash = "SHA-256"): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

function run(
  provider: Provider,
  o: {
    headers: [string, string][];
    body: string;
    secret: string;
    receivedAt?: number;
    now?: number;
  },
): Promise<VerifyResult> {
  return verifySignature({
    provider,
    headers: o.headers,
    body: enc.encode(o.body),
    secret: o.secret,
    receivedAt: o.receivedAt ?? NOW,
    now: o.now ?? NOW,
  });
}

const titles = (r: VerifyResult) => r.findings.map((f) => f.title);

async function stripeHeaders(secret: string, body: string, ts: number): Promise<[string, string][]> {
  const sig = await hmacHex(secret, `${ts}.${body}`);
  return [["Stripe-Signature", `t=${ts},v1=${sig}`]];
}

describe("GitHub", () => {
  const secret = "It's a Secret to Everybody";
  const body = "Hello, World!";
  const published = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

  it("accepts GitHub's published test vector", async () => {
    const r = await run(PROVIDERS.github, { headers: [["X-Hub-Signature-256", published]], body, secret });
    expect(r.status).toBe("valid");
  });

  it("rejects a wrong secret", async () => {
    const r = await run(PROVIDERS.github, {
      headers: [["X-Hub-Signature-256", published]],
      body,
      secret: "something else",
    });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("Signature does not match");
  });

  it("reports a malformed header", async () => {
    const r = await run(PROVIDERS.github, { headers: [["X-Hub-Signature-256", "abc123"]], body, secret });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("Signature header is malformed");
  });
});

describe("Razorpay", () => {
  const secret = "rzp_webhook_secret";
  const compact = '{"event":"payment.captured","amount":49900}';
  const pretty = JSON.stringify(JSON.parse(compact), null, 2);

  it("accepts a correct signature, header name in any case", async () => {
    const sig = await hmacHex(secret, compact);
    const r = await run(PROVIDERS.razorpay, {
      headers: [["x-razorpay-signature", sig]],
      body: compact,
      secret,
    });
    expect(r.status).toBe("valid");
  });

  it("asks for a secret when none is given", async () => {
    const sig = await hmacHex(secret, compact);
    const r = await run(PROVIDERS.razorpay, {
      headers: [["X-Razorpay-Signature", sig]],
      body: compact,
      secret: "",
    });
    expect(r.status).toBe("needs-secret");
  });

  it("names a body that was re-serialized after signing", async () => {
    const sig = await hmacHex(secret, compact); // signed compact, delivered pretty-printed
    const r = await run(PROVIDERS.razorpay, {
      headers: [["X-Razorpay-Signature", sig]],
      body: pretty,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r).join(" ")).toContain("compact JSON");
  });

  it("flags a body that changed after signing", async () => {
    const sig = await hmacHex(secret, '{"amount":100}');
    const r = await run(PROVIDERS.razorpay, {
      headers: [["X-Razorpay-Signature", sig]],
      body: '{"amount":1}',
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("Signature does not match");
  });

  it("names a secret with trailing whitespace", async () => {
    const sig = await hmacHex(secret, compact);
    const r = await run(PROVIDERS.razorpay, {
      headers: [["X-Razorpay-Signature", sig]],
      body: compact,
      secret: `${secret} `,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("The secret you entered has extra whitespace");
  });

  it("names a secret wrapped in quotes", async () => {
    const sig = await hmacHex(secret, compact);
    const r = await run(PROVIDERS.razorpay, {
      headers: [["X-Razorpay-Signature", sig]],
      body: compact,
      secret: `"${secret}"`,
    });
    expect(titles(r)).toContain("The secret you entered is wrapped in quotes");
  });

  it("names a different hash algorithm", async () => {
    const sig = await hmacHex(secret, compact, "SHA-1");
    const r = await run(PROVIDERS.razorpay, {
      headers: [["X-Razorpay-Signature", sig]],
      body: compact,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r).join(" ")).toContain("SHA-1");
  });

  it("warns when a valid body would change if re-serialized", async () => {
    const sig = await hmacHex(secret, pretty); // valid as sent, but not compact
    const r = await run(PROVIDERS.razorpay, {
      headers: [["X-Razorpay-Signature", sig]],
      body: pretty,
      secret,
    });
    expect(r.status).toBe("valid");
    expect(titles(r)).toContain("Parsing and re-serializing this body changes its bytes");
  });
});

describe("Stripe", () => {
  const secret = "whsec_test_secret";
  const body = '{"id":"evt_1","type":"charge.succeeded"}';

  it("accepts a correct signature with a fresh timestamp", async () => {
    const r = await run(PROVIDERS.stripe, {
      headers: await stripeHeaders(secret, body, TS),
      body,
      secret,
      receivedAt: NOW + 2000,
      now: NOW + 3000,
    });
    expect(r.status).toBe("valid");
    expect(titles(r)).toContain("Timestamp was within tolerance when it arrived");
  });

  it("flags a timestamp that was already old on arrival", async () => {
    const oldTs = TS - 3600;
    const r = await run(PROVIDERS.stripe, {
      headers: await stripeHeaders(secret, body, oldTs),
      body,
      secret,
    });
    expect(r.status).toBe("valid"); // the signature itself is fine
    expect(titles(r).join(" ")).toMatch(/old when it arrived/);
  });

  it("warns that replaying a stale event fails the tolerance", async () => {
    const r = await run(PROVIDERS.stripe, {
      headers: await stripeHeaders(secret, body, TS),
      body,
      secret,
      receivedAt: NOW,
      now: NOW + 3_600_000,
    });
    expect(r.status).toBe("valid");
    expect(titles(r)).toContain("Replaying this event will fail the timestamp check");
  });

  it("names a sender that signed without the whsec_ prefix", async () => {
    const r = await run(PROVIDERS.stripe, {
      headers: await stripeHeaders("abc123", body, TS),
      body,
      secret: "whsec_abc123",
    });
    expect(r.status).toBe("invalid");
    expect(titles(r).join(" ")).toContain("whsec_");
  });

  it("names a secret that is missing its whsec_ prefix", async () => {
    const r = await run(PROVIDERS.stripe, {
      headers: await stripeHeaders("whsec_abc123", body, TS),
      body,
      secret: "abc123",
    });
    expect(r.status).toBe("invalid");
    expect(titles(r).join(" ")).toContain("missing its");
  });

  it("reports a malformed header", async () => {
    const r = await run(PROVIDERS.stripe, {
      headers: [["Stripe-Signature", "garbage"]],
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("Signature header is malformed");
  });
});

describe("provider detection", () => {
  it("finds the provider from its header, in any case", () => {
    expect(detectProvider([["stripe-signature", "x"]])).toBe("stripe");
    expect(detectProvider([["X-Hub-Signature-256", "x"]])).toBe("github");
    expect(detectProvider([["X-RAZORPAY-SIGNATURE", "x"]])).toBe("razorpay");
  });

  it("returns null when there is no known header", () => {
    expect(detectProvider([["Content-Type", "application/json"]])).toBeNull();
  });

  it("reports a missing header, and suggests the right provider", async () => {
    const none = await run(PROVIDERS.razorpay, { headers: [], body: "{}", secret: "s" });
    expect(none.status).toBe("no-signature");

    const wrong = await run(PROVIDERS.razorpay, {
      headers: [["X-Hub-Signature-256", "sha256=00"]],
      body: "{}",
      secret: "s",
    });
    expect(wrong.status).toBe("no-signature");
    expect(wrong.findings[0].detail).toContain("GitHub");
  });
});

describe("Shopify", () => {
  const secret = "shpss_secret";
  const body = '{"id":820982911946154500,"email":"jon@example.com"}';

  it("accepts a base64 HMAC of the raw body", async () => {
    const sig = await hmacB64(secret, body);
    const r = await run(PROVIDERS.shopify, {
      headers: [["X-Shopify-Hmac-Sha256", sig]],
      body,
      secret,
    });
    expect(r.status).toBe("valid");
  });

  it("rejects a tampered body", async () => {
    const sig = await hmacB64(secret, body);
    const r = await run(PROVIDERS.shopify, {
      headers: [["X-Shopify-Hmac-Sha256", sig]],
      body: body.replace("jon", "eve"),
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("Signature does not match");
  });

  it("warns when the signature is hex instead of base64", async () => {
    const sig = await hmacHex(secret, body);
    const r = await run(PROVIDERS.shopify, {
      headers: [["X-Shopify-Hmac-Sha256", sig]],
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r).join(" ")).toContain("hex-encoded");
  });
});

describe("Slack", () => {
  const secret = "test-secret";
  const body = "token=abc&team_id=T1&text=hello";

  async function slackHeaders(ts: number, signedBody = body, key = secret): Promise<[string, string][]> {
    const sig = await hmacHex(key, `v0:${ts}:${signedBody}`);
    return [
      ["X-Slack-Signature", `v0=${sig}`],
      ["X-Slack-Request-Timestamp", String(ts)],
    ];
  }

  it("accepts v0:timestamp:body", async () => {
    const r = await run(PROVIDERS.slack, { headers: await slackHeaders(TS), body, secret });
    expect(r.status).toBe("valid");
    expect(titles(r)).toContain("Timestamp was within tolerance when it arrived");
  });

  it("flags a stale timestamp", async () => {
    const r = await run(PROVIDERS.slack, { headers: await slackHeaders(TS - 3600), body, secret });
    expect(r.status).toBe("valid");
    expect(titles(r).join(" ")).toMatch(/old when it arrived/);
  });

  it("rejects a body that changed after signing", async () => {
    const r = await run(PROVIDERS.slack, {
      headers: await slackHeaders(TS, body),
      body: `${body}&extra=1`,
      secret,
    });
    expect(r.status).toBe("invalid");
  });

  it("explains a missing timestamp header", async () => {
    const sig = await hmacHex(secret, `v0:${TS}:${body}`);
    const r = await run(PROVIDERS.slack, {
      headers: [["X-Slack-Signature", `v0=${sig}`]],
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(r.findings[0].detail).toContain("X-Slack-Request-Timestamp");
  });
});

describe("Cashfree", () => {
  const secret = "cf_client_secret";
  const body = '{"data":{"order":{"order_id":"o1"}},"type":"PAYMENT_SUCCESS_WEBHOOK"}';
  const tsMs = String(TS * 1000 + 78);

  it("accepts a base64 HMAC of timestamp + body, header names in any case", async () => {
    const sig = await hmacB64(secret, tsMs + body);
    const r = await run(PROVIDERS.cashfree, {
      headers: [
        ["X-Webhook-Signature", sig],
        ["X-Webhook-Timestamp", tsMs],
      ],
      body,
      secret,
    });
    expect(r.status).toBe("valid");
  });

  it("does not accept a dot between timestamp and body", async () => {
    const sig = await hmacB64(secret, `${tsMs}.${body}`);
    const r = await run(PROVIDERS.cashfree, {
      headers: [
        ["x-webhook-signature", sig],
        ["x-webhook-timestamp", tsMs],
      ],
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
  });

  it("rejects the wrong secret", async () => {
    const sig = await hmacB64("another_secret", tsMs + body);
    const r = await run(PROVIDERS.cashfree, {
      headers: [
        ["x-webhook-signature", sig],
        ["x-webhook-timestamp", tsMs],
      ],
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("Signature does not match");
  });

  it("explains a missing timestamp header", async () => {
    const sig = await hmacB64(secret, tsMs + body);
    const r = await run(PROVIDERS.cashfree, {
      headers: [["x-webhook-signature", sig]],
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(r.findings[0].detail).toContain("x-webhook-timestamp");
  });
});

describe("Custom HMAC mode", () => {
  const secret = "acme_secret";
  const body = '{"order":42}';
  const cfg: CustomConfig = {
    header: "X-Acme-Signature",
    prefix: "sha1=",
    algo: "SHA-1",
    encoding: "hex",
    timestampHeader: "X-Acme-Timestamp",
    separator: ":",
  };

  async function acmeHeaders(): Promise<[string, string][]> {
    const sig = await hmacHex(secret, `${TS}:${body}`, "SHA-1");
    return [
      ["X-Acme-Signature", `sha1=${sig}`],
      ["X-Acme-Timestamp", String(TS)],
    ];
  }

  it("verifies prefix, hash, separator and timestamp as configured", async () => {
    const r = await run(customProvider(cfg), { headers: await acmeHeaders(), body, secret });
    expect(r.status).toBe("valid");
  });

  it("verifies a body-only scheme when no timestamp header is set", async () => {
    const sig = await hmacHex(secret, body);
    const r = await run(
      customProvider({ ...cfg, prefix: "", algo: "SHA-256", timestampHeader: "", separator: "" }),
      { headers: [["X-Acme-Signature", sig]], body, secret },
    );
    expect(r.status).toBe("valid");
  });

  it("reports a header that does not start with the prefix", async () => {
    const r = await run(customProvider({ ...cfg, prefix: "v9=" }), {
      headers: await acmeHeaders(),
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r)).toContain("Signature header is malformed");
  });

  it("names a wrong separator by failing the match", async () => {
    const r = await run(customProvider({ ...cfg, separator: "." }), {
      headers: await acmeHeaders(),
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
  });

  it("names the right hash when the wrong one was selected", async () => {
    const r = await run(customProvider({ ...cfg, algo: "SHA-256" }), {
      headers: await acmeHeaders(),
      body,
      secret,
    });
    expect(r.status).toBe("invalid");
    expect(titles(r).join(" ")).toContain("HMAC-SHA-1");
  });

  it("names a wrong encoding selection", async () => {
    const sig = await hmacB64(secret, body);
    const r = await run(
      customProvider({ ...cfg, prefix: "", algo: "SHA-256", timestampHeader: "", separator: "", encoding: "hex" }),
      { headers: [["X-Acme-Signature", sig]], body, secret },
    );
    expect(r.status).toBe("invalid");
    expect(titles(r).join(" ")).toContain("base64-encoded");
  });

  it("says when the configured header is not on the request", async () => {
    const r = await run(customProvider({ ...cfg, header: "X-Other" }), {
      headers: await acmeHeaders(),
      body,
      secret,
    });
    expect(r.status).toBe("no-signature");
  });
});

describe("detecting the new providers", () => {
  it("finds Shopify, Slack and Cashfree by their headers", () => {
    expect(detectProvider([["x-shopify-hmac-sha256", "x"]])).toBe("shopify");
    expect(detectProvider([["X-Slack-Signature", "x"]])).toBe("slack");
    expect(detectProvider([["X-Webhook-Signature", "x"]])).toBe("cashfree");
  });
});