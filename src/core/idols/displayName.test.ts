import { test } from "node:test";
import assert from "node:assert/strict";
import { DISPLAY_NAME_MAX, parseDisplayName } from "./displayName.js";

test("trims a name and collapses its whitespace onto one line", () => {
  assert.deepEqual(parseDisplayName("  Chaebron \n James "), { ok: true, value: "Chaebron James" });
});

test("an empty or blank name clears it", () => {
  assert.deepEqual(parseDisplayName(""), { ok: true, value: null });
  assert.deepEqual(parseDisplayName("   "), { ok: true, value: null });
});

test("refuses a name that's too long, measured after tidying", () => {
  assert.equal(parseDisplayName("x".repeat(DISPLAY_NAME_MAX + 1)).ok, false);
  assert.equal(parseDisplayName(` ${"x".repeat(DISPLAY_NAME_MAX)} `).ok, true);
});
