export const MAX_HEADERS = 10;
export const MAX_VALUE = 2000;

// names the server sets itself
const FORBIDDEN = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "proxy-authenticate",
  "expect",
]);
const NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;
const VALUE = /^[\t\x20-\x7e]*$/;

export function validateHeaderName(raw: string): string | null {
  const name = raw.trim();
  if (name === "") return "Enter a header name.";
  if (!NAME.test(name)) {
    return `"${name.slice(0, 40)}" is not a valid header name. Use letters, digits and hyphens.`;
  }
  const lower = name.toLowerCase();
  if (FORBIDDEN.has(lower) || lower.startsWith("x-hookreplay-")) {
    return `${name} can't be set here. It is managed automatically.`;
  }
  return null;
}

export function validateHeaderValue(name: string, raw: string): string | null {
  const value = raw.trim();
  if (value === "") return `Enter a value for ${name}.`;
  if (value.length > MAX_VALUE) {
    return `The value of ${name} is too long (up to ${MAX_VALUE} characters).`;
  }
  if (!VALUE.test(value)) {
    return `The value of ${name} can only contain plain ASCII text, with no line breaks.`;
  }
  return null;
}