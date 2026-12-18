import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildIndex,
  normalise,
  resolveTarget,
  suggestActs,
  suggestMembers,
  targetLabel,
  type Resolution,
} from "./resolveIdol.js";

let n = 0;
function idol(
  slug: string,
  stageName: string,
  aliases: string[] = [],
  nativeStageName: string | null = null,
) {
  return { id: `i${++n}`, slug, stageName, nativeStageName, aliases: aliases.map((alias) => ({ alias })) };
}
function act(
  slug: string,
  name: string,
  members: { idol: ReturnType<typeof idol>; left?: boolean }[],
  options: { kind?: "GROUP" | "SOLO"; aliases?: string[]; nativeName?: string } = {},
) {
  return {
    id: `a-${slug}`,
    slug,
    name,
    nativeName: options.nativeName ?? null,
    kind: options.kind ?? ("GROUP" as const),
    disbandDate: null,
    aliases: (options.aliases ?? []).map((alias) => ({ alias })),
    memberships: members.map((m) => ({ leaveDate: m.left ? new Date("2020-01-01") : null, idol: m.idol })),
  };
}

const karina = idol("karina-2000", "Karina", ["Yu Jimin"], "카리나");
const winter = idol("winter-2001", "Winter");
const wonyoung = idol("wonyoung-2004", "Wonyoung");
const yujin = idol("yujin-2003", "Yujin");
const yujinOther = idol("yujin-1999", "Yujin");
const iu = idol("iu-1993", "IU");
const jennie = idol("jennie-1996", "Jennie");

const index = buildIndex([
  act("aespa", "aespa", [{ idol: karina }, { idol: winter }], { nativeName: "에스파" }),
  act("ive", "IVE", [{ idol: wonyoung }, { idol: yujin }]),
  act(
    "izone",
    "IZ*ONE",
    [
      { idol: wonyoung, left: true },
      { idol: yujin, left: true },
    ],
    { aliases: ["IZONE"] },
  ),
  act("clc", "CLC", [{ idol: yujinOther }]),
  act("iu", "IU", [{ idol: iu }], { kind: "SOLO" }),
  act("blackpink", "BLACKPINK", [{ idol: jennie }], { aliases: ["BP"] }),
  act("jennie-solo", "JENNIE", [{ idol: jennie }], { kind: "SOLO" }),
]);

function label(r: Resolution): string {
  switch (r.kind) {
    case "match":
      return `match ${targetLabel(r.target)}`;
    case "choose":
      return `choose ${r.options.map(targetLabel).join(" | ")}`;
    case "needIdol":
      return `needIdol ${r.act.name}`;
    case "request":
      return `request ${r.act ? `[${r.act.slug}]` : (r.actName ?? "-")} / ${r.idolName ?? "-"}`;
    default:
      return r.kind;
  }
}

test("normalise ignores case, spaces, punctuation and full-width forms", () => {
  assert.equal(normalise("IZ*ONE"), "izone");
  assert.equal(normalise(" Yu  Ji-min "), "yujimin");
  assert.equal(normalise("ＩＶＥ"), "ive");
  assert.equal(normalise("카리나"), "카리나");
});

test("resolves slugs, names, aliases and native names", () => {
  assert.equal(label(resolveTarget(index, "aespa", "karina-2000")), "match aespa Karina");
  assert.equal(label(resolveTarget(index, "에스파", "카리나")), "match aespa Karina");
  assert.equal(label(resolveTarget(index, "AESPA", "yu jimin")), "match aespa Karina");
  assert.equal(label(resolveTarget(index, "izone", "wonyoung")), "match IZ*ONE Wonyoung");
  assert.equal(label(resolveTarget(index, "bp", "Jennie")), "match BLACKPINK Jennie");
});

test("an exact act name beats acts that only contain it", () => {
  assert.equal(label(resolveTarget(index, "IVE", "Yujin")), "match IVE Yujin");
});

test("without an act, finds the idol anywhere and asks when it's ambiguous", () => {
  assert.equal(label(resolveTarget(index, "", "Karina")), "match aespa Karina");
  assert.equal(label(resolveTarget(index, null, "Yujin")), "choose CLC Yujin | IVE Yujin | IZ*ONE Yujin");
  assert.equal(label(resolveTarget(index, null, "Jennie")), "choose BLACKPINK Jennie | JENNIE");
});

test("a solo act needs no idol, a group does", () => {
  assert.equal(label(resolveTarget(index, "IU", "")), "match IU");
  assert.equal(label(resolveTarget(index, "", "IU")), "match IU");
  assert.equal(label(resolveTarget(index, "aespa", "")), "needIdol aespa");
});

test("unknown names become requests, keeping the act when only the idol is new", () => {
  assert.equal(label(resolveTarget(index, "ILLIT", "Wonhee")), "request ILLIT / Wonhee");
  assert.equal(label(resolveTarget(index, "aespa", "Ningning")), "request [aespa] / Ningning");
  assert.equal(label(resolveTarget(index, "", "Haneul")), "request - / Haneul");
  assert.equal(label(resolveTarget(index, " ", " ")), "empty");
});

test("one letter only matches exactly", () => {
  assert.equal(label(resolveTarget(index, "", "W")), "request - / W");
});

test("act suggestions: matches first, plus a not-listed entry unless one is exact", () => {
  assert.deepEqual(
    suggestActs(index, "esp").map((s) => s.value),
    ["aespa", "esp"],
  );
  assert.equal(suggestActs(index, "esp")[0]!.name, "aespa (에스파) · Group");
  assert.deepEqual(
    suggestActs(index, "ive").map((s) => s.value),
    ["ive"],
  );
  assert.deepEqual(
    suggestActs(index, "ILLIT").map((s) => s.name),
    ["➕ Not listed: ILLIT"],
  );
  assert.equal(suggestActs(index, "").length, 7);
});

test("member suggestions come from the chosen act, current members first", () => {
  assert.deepEqual(
    suggestMembers(index, "aespa", "").map((s) => s.value),
    ["karina-2000", "winter-2001"],
  );
  assert.deepEqual(
    suggestMembers(index, "izone", "").map((s) => s.name),
    ["Wonyoung (former member)", "Yujin (former member)"],
  );
  assert.deepEqual(
    suggestMembers(index, "aespa", "ning").map((s) => s.name),
    ["➕ Not listed: ning"],
  );
  assert.deepEqual(
    suggestMembers(index, "ILLIT", "Wonhee").map((s) => s.value),
    ["Wonhee"],
  );
  // A typed act name works as well as a slug.
  assert.deepEqual(
    suggestMembers(index, "AESPA", "win").map((s) => s.value),
    ["winter-2001", "win"],
  );
});
