import { test } from "node:test";
import assert from "node:assert/strict";
import type { ImportFile } from "./importData.js";
import { mergeIntoFile } from "./mergeData.js";

// What the database holds, as exportIdolData would give it.
function stored(): ImportFile {
  return {
    companies: [{ name: "Starlight" }, { name: "Moonrise", nativeName: "문라이즈" }],
    idols: [
      { slug: "nova-2001", stageName: "Nova", givenName: "Seoyeon", gender: "FEMALE", nationalities: ["KR"] },
      { slug: "lumi-2002", stageName: "Lumi", givenName: "Jiwoo", gender: "FEMALE" },
      { slug: "haneul-2008", stageName: "Haneul", givenName: "Haneul", gender: "FEMALE" },
    ],
    acts: [
      {
        slug: "stellar",
        kind: "GROUP",
        name: "STELLAR",
        members: [
          { idol: "nova-2001", joinDate: "2020-05-01", positions: [{ position: "LEADER" }] },
          { idol: "lumi-2002", joinDate: "2020-05-01" },
          { idol: "haneul-2008", joinDate: "2026-12-01" },
        ],
      },
      { slug: "haneul", kind: "SOLO", name: "HANEUL", members: [{ idol: "haneul-2008" }] },
    ],
  };
}

// The hand-kept file: notes, its own order, a list it chose to leave out.
function file() {
  return {
    companies: [{ name: "Starlight", notes: "CHECK: founding year" }],
    idols: [
      { slug: "lumi-2002", stageName: "Lumi", givenName: "Jiwoo", gender: "FEMALE", notes: "keep me" },
      { slug: "nova-2001", stageName: "Nova", givenName: "Seoyeon", gender: "FEMALE", nationalities: ["KR"] },
    ],
    acts: [
      {
        slug: "stellar",
        name: "STELLAR",
        notes: "kind left to its default",
        members: [
          { idol: "nova-2001", joinDate: "2020-05-01", positions: [{ position: "LEADER" }] },
          { idol: "lumi-2002", joinDate: "2020-05-01", notes: "CHECK: join date" },
        ],
      },
    ],
  };
}

test("appends what only the database has, after the file's own records", () => {
  const result = mergeIntoFile(file(), stored());
  assert.deepEqual(result.added, {
    companies: ["Moonrise"],
    idols: ["haneul-2008"],
    acts: ["haneul"],
    members: ["stellar: haneul-2008"],
  });
  const merged = result.file as ReturnType<typeof file>;
  assert.deepEqual(
    merged.idols.map((i) => i.slug),
    ["lumi-2002", "nova-2001", "haneul-2008"],
  );
  assert.deepEqual(
    merged.acts[0]!.members.map((m) => m.idol),
    ["nova-2001", "lumi-2002", "haneul-2008"],
  );
});

test("keeps the file's records exactly, notes included", () => {
  const original = file();
  const merged = mergeIntoFile(original, stored()).file as ReturnType<typeof file>;
  assert.deepEqual(merged.companies[0], original.companies[0]);
  assert.deepEqual(merged.idols.slice(0, 2), original.idols);
  assert.equal(merged.acts[0]!.notes, "kind left to its default");
  assert.deepEqual(merged.acts[0]!.members.slice(0, 2), original.acts[0]!.members);
  assert.equal(Object.keys(merged.acts[0]!).includes("kind"), false, "no defaults written in");
});

test("doesn't change the file it was given", () => {
  const original = file();
  const before = JSON.stringify(original);
  mergeIntoFile(original, stored());
  assert.equal(JSON.stringify(original), before);
});

test("an up-to-date file comes back unchanged, with nothing to report", () => {
  const first = mergeIntoFile(file(), stored());
  const second = mergeIntoFile(first.file, stored());
  assert.deepEqual(second.added, { companies: [], idols: [], acts: [], members: [] });
  assert.deepEqual(second.differences, []);
  assert.deepEqual(second.file, first.file);
});

test("doesn't create a list the file left out", () => {
  const onlyActs = { acts: file().acts };
  const db = stored();
  db.companies = [];
  db.idols = [];
  const result = mergeIntoFile(onlyActs, db);
  assert.equal("idols" in result.file, false);
  assert.equal("companies" in result.file, false);
  assert.deepEqual(result.added.acts, ["haneul"]);
});

test("an act that leaves out its members is left that way", () => {
  const f = file();
  const noMembers: Record<string, unknown> = { ...f.acts[0]! };
  delete noMembers.members;
  const result = mergeIntoFile({ ...f, acts: [noMembers] }, stored());
  assert.deepEqual(result.added.members, []);
  assert.equal("members" in (result.file.acts as Record<string, unknown>[])[0]!, false);
});

test("reports disagreements and keeps the file's side", () => {
  const f = file();
  f.idols[0]!.stageName = "Lumi!";
  f.acts[0]!.members[1]!.joinDate = "2020-06-01";
  const result = mergeIntoFile(f, stored());
  assert.equal((result.file.idols as { stageName: string }[])[0]!.stageName, "Lumi!");
  assert.ok(result.differences.includes(`idol "lumi-2002": stageName is "Lumi!" in the file, "Lumi" stored`));
  // A changed join date is a different stint: the stored one is added, and
  // the file's is reported as not stored.
  assert.ok(result.added.members.includes("stellar: lumi-2002"));
  assert.ok(result.differences.some((d) => d.includes("lumi-2002@2020-06-01 is in the file but not stored")));
});

test("counts the file's records that aren't stored yet", () => {
  const f = file();
  f.idols.push({ slug: "new-2009", stageName: "New", givenName: "New", gender: "MALE" } as never);
  const result = mergeIntoFile(f, stored());
  assert.deepEqual(result.notImported, { companies: 0, idols: 1, acts: 0 });
});
