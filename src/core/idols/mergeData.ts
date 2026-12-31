// Brings an import file up to date with the database without rewriting it:
// whatever the database has and the file lacks (companies, idols and acts
// added through the admin portal, and members added to an act the file
// already lists) is appended, and everything already in the file stays
// exactly as written, notes and order included. The file wins wherever the
// two disagree: those places are reported, never changed.
//
// Works on the file as parsed JSON rather than through importFileSchema,
// which would drop the notes and fill in defaults the file never had.

import type { ImportFile } from "./importData.js";

type Json = Record<string, unknown>;

export interface MergeResult {
  file: Json;
  added: {
    companies: string[];
    idols: string[];
    acts: string[];
    // "act: idol" for each member appended to an act the file already had.
    members: string[];
  };
  // Records in both whose values differ, which the merge left as the file
  // has them: either edits in the file not imported yet, or the database
  // changed some other way.
  differences: string[];
  // How many of the file's records aren't in the database yet.
  notImported: { companies: number; idols: number; acts: number };
}

function records(file: Json, list: string): Json[] {
  const value = file[list];
  return Array.isArray(value) ? (value as Json[]) : [];
}

// Missing, undefined and null all mean "no value" in an import file.
function value(record: Json, key: string): unknown {
  return record[key] ?? null;
}

function sameList(a: unknown, b: unknown): boolean {
  const left = Array.isArray(a) ? [...(a as unknown[])].map(String).sort() : [];
  const right = Array.isArray(b) ? [...(b as unknown[])].map(String).sort() : [];
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

function show(v: unknown): string {
  return v === null ? "nothing" : JSON.stringify(v);
}

// Field-by-field comparison of one record. Lists are compared only when the
// file gives one, since leaving a list out means "keep what's stored".
function compare(
  label: string,
  fromFile: Json,
  fromDb: Json,
  fields: string[],
  lists: string[],
  differences: string[],
  defaults: Record<string, unknown> = {},
): void {
  for (const field of fields) {
    const inFile = value(fromFile, field) ?? defaults[field] ?? null;
    const inDb = value(fromDb, field) ?? defaults[field] ?? null;
    if (inFile !== inDb)
      differences.push(`${label}: ${field} is ${show(inFile)} in the file, ${show(inDb)} stored`);
  }
  for (const list of lists) {
    if (!(list in fromFile)) continue;
    if (!sameList(fromFile[list], fromDb[list])) {
      differences.push(
        `${label}: ${list} is ${show(fromFile[list] ?? [])} in the file, ${show(fromDb[list] ?? [])} stored`,
      );
    }
  }
}

const IDOL_FIELDS = [
  "stageName",
  "nativeStageName",
  "familyName",
  "givenName",
  "nativeFamilyName",
  "nativeGivenName",
  "birthDate",
  "birthCity",
  "birthCountry",
  "gender",
];
const ACT_FIELDS = ["kind", "name", "nativeName", "debutDate", "disbandDate", "parent", "deezerArtistId"];

// A membership is one stint, matched on idol and join date as the import does.
function memberKey(member: Json): string {
  return `${String(member.idol)}@${String(value(member, "joinDate") ?? "")}`;
}

function positionsKey(member: Json): string {
  const positions = Array.isArray(member.positions) ? (member.positions as Json[]) : [];
  return JSON.stringify(
    positions
      .map((p) => [p.position, value(p, "startDate"), value(p, "endDate")])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

function mergeMembers(act: Json, dbAct: ImportFile["acts"][number], result: MergeResult): void {
  // An act that leaves out its members keeps whatever is stored, so a re-import
  // can't lose any; there's nothing to protect by adding them.
  if (!Array.isArray(act.members)) return;
  const fileMembers = act.members as Json[];
  const dbMembers = (dbAct.members ?? []) as Json[];
  const fileByKey = new Map(fileMembers.map((m) => [memberKey(m), m]));
  const dbKeys = new Set(dbMembers.map(memberKey));

  for (const dbMember of dbMembers) {
    const fileMember = fileByKey.get(memberKey(dbMember));
    const label = `act "${String(act.slug)}", member ${memberKey(dbMember)}`;
    if (!fileMember) {
      fileMembers.push(dbMember);
      result.added.members.push(`${String(act.slug)}: ${String(dbMember.idol)}`);
      continue;
    }
    compare(label, fileMember, dbMember, ["leaveDate"], [], result.differences);
    if ("positions" in fileMember && positionsKey(fileMember) !== positionsKey(dbMember)) {
      result.differences.push(`${label}: positions differ from what's stored`);
    }
  }
  for (const fileMember of fileMembers) {
    if (!dbKeys.has(memberKey(fileMember))) {
      result.differences.push(
        `act "${String(act.slug)}": member ${memberKey(fileMember)} is in the file but not stored`,
      );
    }
  }
}

/**
 * `file` is the import file as parsed JSON; `db` is exportIdolData's output.
 * Returns a copy of the file with the database's additions appended.
 */
export function mergeIntoFile(file: Json, db: ImportFile): MergeResult {
  const merged = structuredClone(file);
  const result: MergeResult = {
    file: merged,
    added: { companies: [], idols: [], acts: [], members: [] },
    differences: [],
    notImported: { companies: 0, idols: 0, acts: 0 },
  };

  // Each list is appended in the file's own order, and created only when
  // there's something to add, so a file that splits its data up (only acts,
  // say) doesn't grow lists it never had. That keeps a list it left out in
  // the import's "untouched" sense too.
  const appendTo = (list: string, items: Json[]) => {
    if (items.length === 0) return;
    merged[list] = [...records(merged, list), ...items];
  };

  const fileCompanies = new Map(records(merged, "companies").map((c) => [String(c.name), c]));
  const dbCompanies = new Set(db.companies.map((c) => c.name));
  const newCompanies = db.companies.filter((c) => !fileCompanies.has(c.name));
  appendTo("companies", newCompanies);
  result.added.companies = newCompanies.map((c) => c.name);
  for (const c of db.companies) {
    const inFile = fileCompanies.get(c.name);
    if (inFile) compare(`company "${c.name}"`, inFile, c, ["nativeName", "parent"], [], result.differences);
  }
  result.notImported.companies = [...fileCompanies.keys()].filter((name) => !dbCompanies.has(name)).length;

  const fileIdols = new Map(records(merged, "idols").map((i) => [String(i.slug), i]));
  const dbIdols = new Set(db.idols.map((i) => i.slug));
  const newIdols = db.idols.filter((i) => !fileIdols.has(i.slug));
  appendTo("idols", newIdols);
  result.added.idols = newIdols.map((i) => i.slug);
  for (const i of db.idols) {
    const inFile = fileIdols.get(i.slug);
    if (inFile) {
      compare(`idol "${i.slug}"`, inFile, i, IDOL_FIELDS, ["nationalities", "aliases"], result.differences);
    }
  }
  result.notImported.idols = [...fileIdols.keys()].filter((slug) => !dbIdols.has(slug)).length;

  const fileActs = new Map(records(merged, "acts").map((a) => [String(a.slug), a]));
  const dbActs = new Set(db.acts.map((a) => a.slug));
  const newActs = db.acts.filter((a) => !fileActs.has(a.slug));
  appendTo("acts", newActs);
  result.added.acts = newActs.map((a) => a.slug);
  for (const a of db.acts) {
    const inFile = fileActs.get(a.slug);
    if (!inFile) continue;
    compare(`act "${a.slug}"`, inFile, a, ACT_FIELDS, ["aliases"], result.differences, { kind: "GROUP" });
    if ("companies" in inFile) {
      const key = (c: Json) =>
        `${String(c.company)}|${String(value(c, "startDate"))}|${String(value(c, "endDate"))}`;
      const fileCompanyKeys = ((inFile.companies as Json[] | undefined) ?? []).map(key);
      const dbCompanyKeys = ((a.companies ?? []) as Json[]).map(key);
      if (!sameList(fileCompanyKeys, dbCompanyKeys)) {
        result.differences.push(`act "${a.slug}": companies differ from what's stored`);
      }
    }
    mergeMembers(inFile, a, result);
  }
  result.notImported.acts = [...fileActs.keys()].filter((slug) => !dbActs.has(slug)).length;

  return result;
}
