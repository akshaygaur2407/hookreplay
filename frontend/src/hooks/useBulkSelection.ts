import { useEffect, useMemo, useRef, useState } from "react";
import { bulkEvents, clearEvents } from "../lib/api";
import { bulkMessage, runInChunks, type BulkAction } from "../lib/bulk";
import { keepVisible, selectAll, selectRange, toggleId } from "../lib/selection";
import type { HookEvent } from "../lib/types";

interface Options {
  slug: string;
  events: HookEvent[];
  removeEvents: (ids: number[]) => void;
  setPinned: (ids: number[], pinned: boolean) => void;
  reload: () => void;
}

export interface BulkNote {
  text: string;
  ok: boolean;
}

/** Select mode: ticking requests, bulk pin / unpin / delete, and deleting everything on an endpoint. */
export function useBulkSelection({ slug, events, removeEvents, setPinned, reload }: Options) {
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const anchor = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<BulkNote | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const pickedEvents = useMemo(() => events.filter((e) => picked.has(e.id)), [events, picked]);

  // the ticks follow what is in the list
  useEffect(() => {
    setPicked((p) => keepVisible(p, events.map((e) => e.id)));
  }, [events]);

  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 6000);
    return () => window.clearTimeout(t);
  }, [note]);

  function toggleSelecting() {
    if (selecting) setPicked(new Set());
    anchor.current = null;
    setSelecting((v) => !v);
  }

  /** A click on a checkbox. With Shift held, everything from the last click to this one changes. */
  function togglePicked(id: number, shift: boolean) {
    if (shift && anchor.current !== null) {
      const ordered = events.map((e) => e.id);
      setPicked(selectRange(picked, ordered, anchor.current, id, !picked.has(id)));
    } else {
      setPicked(toggleId(picked, id));
    }
    anchor.current = id;
  }

  const selectAllLoaded = () => setPicked(selectAll(events.map((e) => e.id)));
  const selectNone = () => setPicked(new Set());

  async function runBulk(action: BulkAction) {
    const ids = pickedEvents.map((e) => e.id);
    if (ids.length === 0) return;
    setBusy(true);
    setNote(null);
    const outcome = await runInChunks(ids, (part) => bulkEvents(slug, action, part));
    if (action === "delete") removeEvents(outcome.ids);
    else setPinned(outcome.ids, action === "pin");
    setNote(bulkMessage(action, outcome));
    setDeleteOpen(false);
    setBusy(false);
  }

  function openClear() {
    setClearError(null);
    setClearOpen(true);
  }

  async function confirmClear(keepPinned: boolean) {
    setClearBusy(true);
    setClearError(null);
    try {
      const r = await clearEvents(slug, keepPinned);
      setClearOpen(false);
      setPicked(new Set());
      reload();
      setNote({
        ok: true,
        text:
          r.deleted === 0
            ? "There was nothing to delete."
            : `Deleted ${r.deleted} ${r.deleted === 1 ? "request" : "requests"}.`,
      });
    } catch (e) {
      setClearError((e as Error).message);
    } finally {
      setClearBusy(false);
    }
  }

  return {
    selecting,
    toggleSelecting,
    picked,
    pickedEvents,
    togglePicked,
    selectAllLoaded,
    selectNone,
    busy,
    note,
    runBulk,
    deleteOpen,
    setDeleteOpen,
    clearOpen,
    setClearOpen,
    openClear,
    clearBusy,
    clearError,
    confirmClear,
  };
}

export type BulkSelection = ReturnType<typeof useBulkSelection>;