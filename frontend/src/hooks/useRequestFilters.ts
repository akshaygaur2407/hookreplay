import { useCallback, useMemo, useState } from "react";
import { activeField, fieldProblem, type FieldOp } from "../lib/fieldPath";
import { isFiltering, type EventFilters } from "../lib/filters";
import { useDebounced } from "./useDebounced";

/** Everything about the search and filter controls, and the filters object sent to the server. */
export function useRequestFilters() {
  const [search, setSearch] = useState("");
  const [method, setMethod] = useState("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [fieldOpen, setFieldOpen] = useState(false);
  const [fieldPath, setFieldPath] = useState("");
  const [fieldOp, setFieldOp] = useState<FieldOp>("equals");
  const [fieldValue, setFieldValue] = useState("");

  const debouncedSearch = useDebounced(search, 300);
  const debouncedPath = useDebounced(fieldPath, 300);
  const debouncedValue = useDebounced(fieldValue, 300);

  // only a complete, valid field filter is sent to the server
  const field = useMemo(
    () => activeField({ path: debouncedPath, op: fieldOp, value: debouncedValue }),
    [debouncedPath, fieldOp, debouncedValue],
  );

  const filters = useMemo<EventFilters>(
    () => ({ q: debouncedSearch, method, pinnedOnly, field }),
    [debouncedSearch, method, pinnedOnly, field],
  );

  const clear = useCallback(() => {
    setSearch("");
    setMethod("");
    setPinnedOnly(false);
    setFieldPath("");
    setFieldValue("");
    setFieldOp("equals");
  }, []);

  return {
    search,
    setSearch,
    method,
    setMethod,
    pinnedOnly,
    setPinnedOnly,
    fieldOpen,
    setFieldOpen,
    fieldPath,
    setFieldPath,
    fieldOp,
    setFieldOp,
    fieldValue,
    setFieldValue,
    fieldHint: fieldProblem({ path: fieldPath, op: fieldOp, value: fieldValue }),
    filters, // what useEvents takes
    filtersActive: isFiltering(filters), // a filter is being applied
    hasTypedFilter: search.trim() !== "" || method !== "" || pinnedOnly || fieldPath.trim() !== "",
    clear,
  };
}

export type RequestFilters = ReturnType<typeof useRequestFilters>;