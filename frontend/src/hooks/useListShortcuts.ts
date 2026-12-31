import { useEffect } from "react";
import { isTypingTarget, moveSelection, shortcutAction } from "../lib/shortcuts";
import type { HookEvent } from "../lib/types";

interface Options {
  events: HookEvent[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  searchRef: { current: HTMLInputElement | null };
}

/** j and k move through the list, / jumps to the search box. */
export function useListShortcuts({ events, selectedId, onSelect, searchRef }: Options) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented) return;
      if (isTypingTarget(e.target as HTMLElement | null)) return;
      if (document.querySelector("dialog[open]")) return; // a dialog has the focus
      const action = shortcutAction(e.key, { ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey });
      if (!action) return;
      e.preventDefault();

      if (action === "search") {
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }

      const next = moveSelection(
        events.map((x) => x.id),
        selectedId,
        action === "next" ? 1 : -1,
      );
      if (next !== null && next !== selectedId) {
        onSelect(next);
        requestAnimationFrame(() =>
          document
            .querySelector(`[data-event-id="${next}"]`)
            ?.scrollIntoView({ block: "nearest" }),
        );
      }
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [events, selectedId, onSelect, searchRef]);
}