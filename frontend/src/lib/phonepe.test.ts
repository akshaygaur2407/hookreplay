import { describe, expect, it } from "vitest";

import { checkPhonePe, readPhonePeHash } from "./phonepe";

const HASH = "ab".repeat(16);

async function headersFor(text: string): Promise<[string, string][]> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return [["Authorization", hex]];
}

describe("PhonePe", () => {
  it("accepts the right credentials", async () => {
    expect((await checkPhonePe(await headersFor("user:pass"), "user", "pass")).ok).toBe(true);
  });

  it("rejects wrong ones and points out stray spaces", async () => {
    const headers = await headersFor("user:pass");
    expect((await checkPhonePe(headers, "user", "nope")).ok).toBe(false);
    expect((await checkPhonePe(headers, "user ", "pass")).message).toContain("trimming");
  });

  it("only reads a SHA-256 shaped header", () => {
    expect(readPhonePeHash([["authorization", HASH]])).toBeNull();
    expect(readPhonePeHash([["authorization", `SHA256(${HASH}${HASH})`]])).toBe(HASH + HASH);
    expect(readPhonePeHash([])).toBeNull();
  });
});
