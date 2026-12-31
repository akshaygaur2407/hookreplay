export function toggleId(selected: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Shift-click: everything between the anchor and the clicked row gets the clicked row's new state. */
export function selectRange(
  selected: ReadonlySet<number>,
  orderedIds: readonly number[],
  anchorId: number | null,
  targetId: number,
  select: boolean,
): Set<number> {
  const a = anchorId === null ? -1 : orderedIds.indexOf(anchorId);
  const b = orderedIds.indexOf(targetId);
  if (b === -1) return new Set(selected);
  if (a === -1) {
    const next = new Set(selected);
    if (select) next.add(targetId);
    else next.delete(targetId);
    return next;
  }

  const next = new Set(selected);
  for (const id of orderedIds.slice(Math.min(a, b), Math.max(a, b) + 1)) {
    if (select) next.add(id);
    else next.delete(id);
  }
  return next;
}

export const selectAll = (ids: readonly number[]): Set<number> => new Set(ids);

/** Drops ticks for requests that are no longer in the list. Returns the same set when nothing changed. */
export function keepVisible(selected: Set<number>, visibleIds: readonly number[]): Set<number> {
  if (selected.size === 0) return selected;
  const visible = new Set(visibleIds);
  let changed = false;
  const next = new Set<number>();
  for (const id of selected) {
    if (visible.has(id)) next.add(id);
    else changed = true;
  }
  return changed ? next : selected;
}

export const selectionLabel = (n: number): string => `${n} selected`;