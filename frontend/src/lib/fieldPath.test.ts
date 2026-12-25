import { describe, expect, it } from "vitest";
import { activeField, fieldProblem, parseFieldPath, stepLabel } from "./fieldPath";

const VALID: [string, string[]][] = [
  ["data", ["k:data"]],
  ["data.object.id", ["k:data", "k:object", "k:id"]],
  ["items[0].sku", ["k:items", "i:0", "k:sku"]],
  ["items[*].sku", ["k:items", "*", "k:sku"]],
  ["a[0][1]", ["k:a", "i:0", "i:1"]],
  ["[0].id", ["i:0", "k:id"]],
  ['["a.b"].c', ["k:a.b", "k:c"]],
  ['data["x y"].z', ["k:data", "k:x y", "k:z"]],
  ["items.0.sku", ["k:items", "k:0", "k:sku"]],
  ["  data.id  ", ["k:data", "k:id"]],
  ["x-request-id", ["k:x-request-id"]],
  ["a[007]", ["k:a", "i:7"]],
  [Array(20).fill("a").join("."), Array(20).fill("k:a")],
];

const INVALID = [
  "", "   ", ".", ".a", "a.", "a..b", "a[", "a[]", "a[x]", "a[-1]", "a[0]b",
  'a["x"', 'a[""]', "a]b", 'a"b', "a[1234567]", "[*", Array(21).fill("a").join("."),
];

describe("parseFieldPath", () => {
  it.each(VALID)("reads %j", (path, labels) => {
    const parsed = parseFieldPath(path);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.steps.map(stepLabel)).toEqual(labels);
  });

  it.each(INVALID)("rejects %j", (path) => {
    const parsed = parseFieldPath(path);
    expect(parsed.ok).toBe(false);
  });

  it("says what is wrong", () => {
    const message = (path: string) => {
      const parsed = parseFieldPath(path);
      return parsed.ok ? "" : parsed.error;
    };
    expect(message("a..b")).toMatch(/empty part/);
    expect(message("a[")).toMatch(/never closed/);
    expect(message("a[x]")).toMatch(/Inside/);
    expect(message("a[0]b")).toMatch(/dot between/);
    expect(message("")).toMatch(/Enter the JSON field/);
  });
});

describe("activeField", () => {
  it("is ready once the path is valid and a value is given", () => {
    expect(activeField({ path: " data.id ", op: "equals", value: " x " })).toEqual({
      path: "data.id",
      op: "equals",
      value: "x",
    });
  });

  it("does not need a value for exists, and drops it", () => {
    expect(activeField({ path: "data.id", op: "exists", value: "leftover" })).toEqual({
      path: "data.id",
      op: "exists",
      value: "",
    });
  });

  it.each([
    [{ path: "", op: "equals", value: "x" }],
    [{ path: "data.", op: "equals", value: "x" }],
    [{ path: "data.id", op: "equals", value: "" }],
    [{ path: "data.id", op: "contains", value: "   " }],
  ] as const)("waits while %j is incomplete", (f) => {
    expect(activeField({ ...f })).toBeNull();
  });
});

describe("fieldProblem", () => {
  it("says nothing while the path is empty", () => {
    expect(fieldProblem({ path: "", op: "equals", value: "" })).toBeNull();
  });

  it("explains a path that is not valid yet", () => {
    expect(fieldProblem({ path: "data.", op: "equals", value: "x" })).toMatch(/empty part/);
  });

  it("asks for a value when one is needed", () => {
    expect(fieldProblem({ path: "data.id", op: "equals", value: "" })).toMatch(/Enter a value/);
    expect(fieldProblem({ path: "data.id", op: "exists", value: "" })).toBeNull();
  });

  it("says nothing when the filter is complete", () => {
    expect(fieldProblem({ path: "data.id", op: "equals", value: "x" })).toBeNull();
  });
});