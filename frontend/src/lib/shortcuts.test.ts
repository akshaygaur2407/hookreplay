import { describe, expect, it } from "vitest";
import { isTypingTarget, moveSelection, shortcutAction } from "./shortcuts";

const plain = { ctrl: false, meta: false, alt: false };

describe("shortcutAction", () => {
  it.each([
    ["j", "next"],
    ["k", "previous"],
    ["/", "search"],
  ])("maps %s to %s", (key, action) => {
    expect(shortcutAction(key, plain)).toBe(action);
  });

  it.each(["a", "J", "ArrowDown", "Enter", " ", "?"])("ignores %s", (key) => {
    expect(shortcutAction(key, plain)).toBeNull();
  });

  it("ignores shortcuts that use Ctrl, Cmd or Alt", () => {
    expect(shortcutAction("j", { ...plain, ctrl: true })).toBeNull();
    expect(shortcutAction("k", { ...plain, meta: true })).toBeNull();
    expect(shortcutAction("/", { ...plain, alt: true })).toBeNull();
  });
});

describe("isTypingTarget", () => {
  it.each(["input", "TEXTAREA", "Select"])("treats %s as typing", (tagName) => {
    expect(isTypingTarget({ tagName })).toBe(true);
  });

  it("treats editable content as typing", () => {
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("does not treat buttons, links or the page itself as typing", () => {
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget({ tagName: "A" })).toBe(false);
    expect(isTypingTarget({ tagName: "BODY" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("moveSelection", () => {
  const ids = [10, 9, 8, 7];

  it("moves one request at a time", () => {
    expect(moveSelection(ids, 9, 1)).toBe(8);
    expect(moveSelection(ids, 9, -1)).toBe(10);
  });

  it("stays put at either end", () => {
    expect(moveSelection(ids, 7, 1)).toBe(7);
    expect(moveSelection(ids, 10, -1)).toBe(10);
  });

  it("starts at the top when nothing, or something missing, is selected", () => {
    expect(moveSelection(ids, null, 1)).toBe(10);
    expect(moveSelection(ids, null, -1)).toBe(10);
    expect(moveSelection(ids, 55, 1)).toBe(10);
  });

  it("returns null for an empty list", () => {
    expect(moveSelection([], null, 1)).toBeNull();
  });
});