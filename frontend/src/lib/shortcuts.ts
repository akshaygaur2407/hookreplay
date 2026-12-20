export type ShortcutAction = "next" | "previous" | "search";

export function shortcutAction(
  key: string,
  mods: { ctrl: boolean; meta: boolean; alt: boolean },
): ShortcutAction | null {
  if (mods.ctrl || mods.meta || mods.alt) return null; // never fight the browser
  switch (key) {
    case "j":
      return "next"; // down the list, towards older requests
    case "k":
      return "previous";
    case "/":
      return "search";
    default:
      return null;
  }
}

/** True when keystrokes belong to a form control rather than to the page. */
export function isTypingTarget(
  el: { tagName?: string; isContentEditable?: boolean } | null,
): boolean {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true;
}

/** The request to select after moving one step. Stays put at either end. */
export function moveSelection(
  ids: number[],
  selectedId: number | null,
  step: 1 | -1,
): number | null {
  if (ids.length === 0) return null;
  const i = selectedId === null ? -1 : ids.indexOf(selectedId);
  if (i === -1) return ids[0];
  return ids[Math.min(ids.length - 1, Math.max(0, i + step))];
}