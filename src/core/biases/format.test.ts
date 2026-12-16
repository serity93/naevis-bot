import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildBiasListParts,
  formatBiasMessages,
  sharedBiasPicks,
  type BiasAct,
  type BiasActMember,
  type BiasPick,
} from "./format.js";

function member(idolId: string, birth: string | null, current = true): BiasActMember {
  return { idolId, stageName: idolId, birthDate: birth ? new Date(birth) : null, current };
}

function group(id: string, name: string, members: BiasActMember[], disbanded = false): BiasAct {
  return { id, name, kind: "GROUP", disbanded, parentActName: null, members };
}

function solo(id: string, name: string, idolId: string, birth: string | null = null): BiasAct {
  return { id, name, kind: "SOLO", disbanded: false, parentActName: null, members: [member(idolId, birth)] };
}

const lesserafim = group("lsf", "LE SSERAFIM", [
  member("Sakura", "1998-03-19"),
  member("Garam", "2005-11-16", false),
  member("Chaewon", "2000-08-01"),
  member("Yunjin", "2001-10-08"),
  member("Kazuha", "2003-08-09"),
  member("Eunchae", "2006-11-10"),
]);
const aespa = group("aespa", "aespa", [
  member("Karina", "2000-04-11"),
  member("Giselle", "2000-10-30"),
  member("Winter", "2001-01-01"),
  member("Ningning", "2002-10-23"),
]);
const izone = group(
  "izone",
  "IZ*ONE",
  ["A", "B", "C"].map((n) => member(n, null, false)),
  true,
);
const acts = [
  lesserafim,
  aespa,
  izone,
  solo("iu", "IU", "IU", "1993-05-16"),
  solo("ty", "Taeyeon", "Taeyeon", "1989-03-09"),
  solo("x", "Xin", "Xin"),
];

function picks(actId: string, ...idolIds: string[]): BiasPick[] {
  return idolIds.map((idolId) => ({ actId, idolId }));
}

const currentLsf = ["Sakura", "Chaewon", "Yunjin", "Kazuha", "Eunchae"];

test("groups sort A to Z ignoring case, members and soloists oldest first, soloists last", () => {
  const parts = buildBiasListParts(acts, [
    ...picks("lsf", "Kazuha", "Sakura"),
    ...picks("aespa", "Winter", "Karina"),
    ...picks("ty", "Taeyeon"),
    ...picks("iu", "IU"),
    ...picks("x", "Xin"),
  ]);
  assert.deepEqual(formatBiasMessages("Sean's biases: ", parts, 500), [
    "Sean's biases: aespa Karina, Winter | LE SSERAFIM Sakura, Kazuha | SOLOISTS: Taeyeon, IU, Xin",
  ]);
});

test("every member ever reads as the all-time OT", () => {
  const parts = buildBiasListParts(acts, picks("lsf", ...currentLsf, "Garam"));
  assert.deepEqual(parts.groups, ["LE SSERAFIM OT6"]);
});

test("every current member reads as the current OT, with former members after it", () => {
  assert.deepEqual(buildBiasListParts(acts, picks("lsf", ...currentLsf)).groups, ["LE SSERAFIM OT5"]);
});

test("a group with no former members reads as one OT", () => {
  const all = aespa.members.map((m) => m.idolId);
  assert.deepEqual(buildBiasListParts(acts, picks("aespa", ...all)).groups, ["aespa OT4"]);
});

test("a disbanded group only collapses when everyone is picked", () => {
  assert.deepEqual(buildBiasListParts(acts, picks("izone", "A", "B", "C")).groups, ["IZ*ONE OT3"]);
  assert.deepEqual(buildBiasListParts(acts, picks("izone", "A", "C")).groups, ["IZ*ONE A, C"]);
});

test("current OT plus some of several former members", () => {
  const ex = group("ex", "EX", [
    member("A", "1990-01-01"),
    member("B", "1991-01-01"),
    member("C", "1992-01-01", false),
    member("D", "1993-01-01", false),
  ]);
  assert.deepEqual(buildBiasListParts([ex], picks("ex", "A", "B", "D")).groups, ["EX OT2, D"]);
});

test("never OT1", () => {
  const duo = group("duo", "DUO", [member("A", "1990-01-01"), member("B", "1991-01-01", false)]);
  assert.deepEqual(buildBiasListParts([duo], picks("duo", "A")).groups, ["DUO A"]);
});

test("unknown birthdays sort after known ones", () => {
  const g = group("g", "G", [member("Zed", null), member("Amy", null), member("Old", "1990-01-01")]);
  // Two of three picked, so names rather than OT.
  assert.deepEqual(buildBiasListParts([g], picks("g", "Zed", "Old")).groups, ["G Old, Zed"]);
});

test("picks for idols no longer in the act are ignored", () => {
  assert.equal(buildBiasListParts(acts, picks("aespa", "Nobody")).groups.length, 0);
});

test("long lists split between groups and repeat the soloist label", () => {
  const parts = { groups: ["AAAA x", "BBBB y", "CCCC z"], soloists: ["S1", "S2", "S3", "S4"] };
  const messages = formatBiasMessages("H: ", parts, 20);
  assert.deepEqual(messages, ["H: AAAA x | BBBB y", "CCCC z", "SOLOISTS: S1, S2, S3", "SOLOISTS: S4"]);
  for (const m of messages) assert.ok(m.length <= 20);
});

test("shared picks are the overlap only", () => {
  const mine = [...picks("aespa", "Karina", "Winter"), ...picks("iu", "IU")];
  const theirs = [...picks("aespa", "Winter", "Giselle"), ...picks("iu", "IU"), ...picks("ty", "Taeyeon")];
  assert.deepEqual(sharedBiasPicks(mine, theirs), [...picks("aespa", "Winter"), ...picks("iu", "IU")]);
});

test("the same idol in different acts isn't shared", () => {
  assert.deepEqual(sharedBiasPicks(picks("izone", "Chaewon"), picks("lsf", "Chaewon")), []);
});

test("no overlap shares nothing", () => {
  assert.deepEqual(sharedBiasPicks(picks("aespa", "Karina"), picks("aespa", "Winter")), []);
  assert.deepEqual(sharedBiasPicks(picks("aespa", "Karina"), []), []);
});

test("a shared whole group still reads as OT", () => {
  const all = aespa.members.map((m) => m.idolId);
  const shared = sharedBiasPicks(picks("aespa", ...all), [...picks("aespa", ...all), ...picks("iu", "IU")]);
  assert.deepEqual(buildBiasListParts(acts, shared).groups, ["aespa OT4"]);
});

test("escape applies to names, not separators", () => {
  const parts = buildBiasListParts(acts, picks("izone", "A"), (s) => s.replace(/\*/g, "\\*"));
  assert.deepEqual(parts.groups, ["IZ\\*ONE A"]);
});
