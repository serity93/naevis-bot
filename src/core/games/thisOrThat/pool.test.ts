import { test } from "node:test";
import assert from "node:assert/strict";
import { ContestantPicker, contestantLines, contestantText, distinctIdols, type Contestant } from "./pool.js";

const c = (idolId: string, actId = "grp", kind: Contestant["actKind"] = "GROUP"): Contestant => ({
  idolId,
  actId,
  stageName: idolId.toUpperCase(),
  actName: actId === "grp" ? "Group" : actId,
  actKind: kind,
});

// A deterministic stand-in for Math.random.
function seeded(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

test("every idol is drawn once before anyone repeats", () => {
  const pool = ["a", "b", "c", "d", "e"].map((id) => c(id));
  const picker = new ContestantPicker(pool, seeded(1));
  const firstLap = Array.from({ length: 5 }, () => picker.next()!.idolId);
  assert.deepEqual([...firstLap].sort(), ["a", "b", "c", "d", "e"]);
  // The pool starts over rather than running dry.
  assert.ok(picker.next());
});

test("an idol on screen is never drawn, even in another act", () => {
  const pool = [c("a"), c("a", "solo-a", "SOLO"), c("b")];
  for (let seed = 1; seed < 50; seed++) {
    const picker = new ContestantPicker(pool, seeded(seed));
    assert.equal(picker.next(new Set(["a"]))?.idolId, "b");
  }
});

test("nobody left to draw gives null", () => {
  const picker = new ContestantPicker([c("a")]);
  assert.equal(picker.next(new Set(["a"])), null);
  assert.equal(new ContestantPicker([]).next(), null);
});

test("an idol in several acts counts once", () => {
  assert.equal(distinctIdols([c("a"), c("a", "solo-a", "SOLO"), c("b")]), 2);
});

test("card lines and chat text", () => {
  assert.deepEqual(contestantLines(c("karina", "aespa")), { act: "aespa", name: "KARINA" });
  assert.equal(contestantText(c("karina", "aespa")), "aespa KARINA");
  assert.deepEqual(contestantLines(c("iu", "IU", "SOLO")), { act: "Soloist", name: "IU" });
  assert.equal(contestantText(c("iu", "IU", "SOLO")), "IU");
});

test("a file's custom name replaces the act and the name", () => {
  const chaewon = c("chaewon", "LE SSERAFIM");
  assert.deepEqual(contestantLines(chaewon, "Chaebron"), { act: "", name: "Chaebron" });
  assert.equal(contestantText(chaewon, "Chaebron"), "Chaebron");
  assert.equal(contestantText(chaewon, null), "LE SSERAFIM CHAEWON");
});
