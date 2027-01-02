import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFillPrompt, cleanAnswer } from "./fillBlank.js";

const clean = (raw: string, message = "Winter gifts you ___!", description = "a silly gift for a fan") =>
  cleanAnswer(raw, description, message);

test("ends the prompt with the message and the description", () => {
  const last = buildFillPrompt("a silly gift", "Winter gifts you ___!").at(-1)!;
  assert.equal(last.role, "user");
  assert.match(last.content, /Winter gifts you ___!\n.*a silly gift$/);
});

test("keeps only what goes in the blank", () => {
  assert.equal(clean("a signed album"), "a signed album");
  assert.equal(clean('"a signed album."\n\nI hope that helps!'), "a signed album");
  assert.equal(clean("Winter gifts you a signed album!"), "a signed album");
  assert.equal(clean('"winter gifts you a signed album!"'), "a signed album");
  // A sentence that ends the message keeps its full stop.
  assert.equal(clean("Fortune: Bring socks.", "Fortune: ___"), "Bring socks.");
  assert.ok(clean("la ".repeat(200))!.length <= 200);
});

test("refuses answers that are no use", () => {
  for (const raw of [
    "",
    "...",
    "___",
    "A silly gift for a fan.",
    "an album, a silly gift for a fan",
    "a hugрафite",
    "a pair of限量版 earrings",
    "I'm sorry, but I can't help with that.",
  ]) {
    assert.equal(clean(raw), null, raw);
  }
  // Sharing a few words with the description is fine.
  assert.equal(clean("a gift for a cat named after a fan"), "a gift for a cat named after a fan");
});
