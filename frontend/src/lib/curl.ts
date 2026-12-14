const SKIP = new Set([
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-authenticate",
  "accept-encoding",
]);

export interface CurlInput {
  method: string;
  url: string;
  headers: [string, string][];
  body: Uint8Array;
}

/** Single-quote a value for a POSIX shell. Inside single quotes nothing expands. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function hasUnsafeControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10) || c === 127) return true;
  }
  return false;
}

/** The body as text, or null when it is binary or has characters a terminal would mangle. */
function asText(body: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    return hasUnsafeControl(text) ? null : text;
  } catch {
    return null;
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function toCurl({ method, url, headers, body }: CurlInput): string {
  const verb = method.toUpperCase();
  const head = verb === "HEAD";

  // the method and URL stay together on the first line
  const first = `${head ? "curl --head" : `curl -X ${verb}`} ${shellQuote(url)}`;
  const rest: string[] = [];

  let hasContentType = false;
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (lower === "content-type") hasContentType = true;
    if (SKIP.has(lower)) continue;
    rest.push(`-H ${shellQuote(`${name}: ${value}`)}`);
  }

  let prefix = "";
  if (body.length > 0 && !head) {
    // without this, curl adds its own form-encoded content type
    if (!hasContentType) rest.push(`-H ${shellQuote("Content-Type:")}`);

    const text = asText(body);
    if (text !== null) {
      rest.push(`--data-binary ${shellQuote(text)}`);
    } else {
      // binary or control characters: rebuild the exact bytes from base64
      prefix = `echo ${shellQuote(toBase64(body))} | base64 -d | `;
      rest.push("--data-binary @-");
    }
  }

  return prefix + [first, ...rest].join(" \\\n  ");
}