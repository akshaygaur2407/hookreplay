import { describe, expect, it } from "vitest";
import {
  PROVIDERS,
  detectProvider,
  verifySignature,
  type Provider,
  type VerifyResult,
} from "./signatures";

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