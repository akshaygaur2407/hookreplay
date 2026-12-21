const KEY = "hookreplay:chaos-target"; // shared with the Chaos tab and Copy as cURL

export function getLastTarget(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function setLastTarget(value: string): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // storage is unavailable: the URL just isn't remembered
  }
}