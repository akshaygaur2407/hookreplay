/** PhonePe PG v2 webhooks send Authorization: SHA256(username:password). The body is not signed. */

export type PhonePeResult = { ok: boolean; message: string };

/** The 64 hex characters in the header, or null. Tolerates a "SHA256 " or "SHA256(...)" wrapper. */
export function readPhonePeHash(headers: [string, string][]): string | null {
  const value = headers.find(([name]) => name.toLowerCase() === "authorization")?.[1] ?? "";
  const match = /^\s*(?:sha256[\s(]*)?([0-9a-f]{64})\)?\s*$/i.exec(value);
  return match ? match[1].toLowerCase() : null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function checkPhonePe(
  headers: [string, string][],
  username: string,
  password: string,
): Promise<PhonePeResult> {
  const received = readPhonePeHash(headers);
  if (!received) {
    return { ok: false, message: "No Authorization header holding a SHA-256 hash was received." };
  }
  if ((await sha256Hex(`${username}:${password}`)) === received) {
    return { ok: true, message: "The username and password match. PhonePe does not sign the body." };
  }
  if ((await sha256Hex(`${username.trim()}:${password.trim()}`)) === received) {
    return { ok: false, message: "It matches after trimming: you have stray spaces or a new line." };
  }
  return {
    ok: false,
    message: "No match. Use the webhook username and password from the PhonePe dashboard, not API keys.",
  };
}
