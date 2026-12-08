// Bulk import of idols, groups and companies from a JSON document — the shape
// is `importFileSchema` below, and data/idols.example.json shows one in full.
//
// Safe to re-run. Idols and groups are matched on slug, companies on name:
// a match is updated, anything else is created. Each one listed in the file
// replaces what's stored for it — an optional field left out is cleared. Lists
// on it (aliases, nationalities, companies, members, positions) are the
// exception: leave one out and the stored list is untouched; give one, even
// empty, and the stored list is made to match it. Nothing absent from the file
// is touched or deleted.
//
// The whole import is one transaction, so a failure part-way writes nothing.

import { Gender, type Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";

type Tx = Prisma.TransactionClient;

// --- File format -------------------------------------------------------------

const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const slug = z.string().regex(SLUG_PATTERN, "must be lowercase letters, digits and single hyphens");
const text = z.string().trim().min(1, "must not be empty");
const optionalText = text.nullish();
const countryCode = z.string().regex(/^[A-Z]{2}$/, "must be a two-letter ISO country code, like KR");
const positionCode = z.string().regex(/^[A-Z_]+$/, "must be a position code, like LEADER");

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date written YYYY-MM-DD")
  .refine((s) => {
    // Rejects 2021-02-30 and the like, which Date would otherwise roll over.
    const d = toDate(s);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, "is not a real date");
const optionalDate = date.nullish();

// ISO dates compare correctly as strings.
function inOrder(start: string | null | undefined, end: string | null | undefined): boolean {
  return start == null || end == null || end >= start;
}

const companySchema = z
  .object({
    name: text,
    nativeName: optionalText,
    parent: optionalText, // another company's name
  })
  .strict()
  .refine((c) => c.parent !== c.name, { message: "a company can't be its own parent", path: ["parent"] });

const idolSchema = z
  .object({
    slug,
    stageName: text,
    nativeStageName: optionalText,
    familyName: optionalText,
    givenName: text,
    nativeFamilyName: optionalText,
    nativeGivenName: optionalText,
    birthDate: optionalDate,
    birthCity: optionalText,
    birthCountry: countryCode.nullish(),
    gender: z.nativeEnum(Gender),
    nationalities: z.array(countryCode).optional(),
    aliases: z.array(text).optional(),
  })
  .strict();

const positionSchema = z
  .object({ position: positionCode, startDate: optionalDate, endDate: optionalDate })
  .strict()
  .refine((p) => inOrder(p.startDate, p.endDate), {
    message: "endDate is before startDate",
    path: ["endDate"],
  });

const memberSchema = z
  .object({
    idol: slug,
    joinDate: optionalDate,
    leaveDate: optionalDate,
    positions: z.array(positionSchema).optional(),
  })
  .strict()
  .refine((m) => inOrder(m.joinDate, m.leaveDate), {
    message: "leaveDate is before joinDate",
    path: ["leaveDate"],
  });

const groupCompanySchema = z
  .object({ company: text, startDate: optionalDate, endDate: optionalDate })
  .strict()
  .refine((c) => inOrder(c.startDate, c.endDate), {
    message: "endDate is before startDate",
    path: ["endDate"],
  });

const groupSchema = z
  .object({
    slug,
    name: text,
    nativeName: optionalText,
    debutDate: optionalDate,
    disbandDate: optionalDate,
    parent: slug.nullish(), // the main group's slug, for a sub-unit
    aliases: z.array(text).optional(),
    companies: z.array(groupCompanySchema).optional(),
    members: z.array(memberSchema).optional(),
  })
  .strict()
  .superRefine((g, ctx) => {
    if (!inOrder(g.debutDate, g.disbandDate)) {
      ctx.addIssue({ code: "custom", message: "disbandDate is before debutDate", path: ["disbandDate"] });
    }
    if (g.parent === g.slug) {
      ctx.addIssue({ code: "custom", message: "a group can't be its own parent", path: ["parent"] });
    }
    if (g.companies && g.companies.filter((c) => c.endDate == null).length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "more than one current company (only one entry may have no endDate)",
        path: ["companies"],
      });
    }
    const seen = new Set<string>();
    g.members?.forEach((m, i) => {
      const key = `${m.idol}@${m.joinDate ?? ""}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: `${m.idol} is listed twice with the same joinDate`,
          path: ["members", i],
        });
      }
      seen.add(key);
    });
  });

export const importFileSchema = z
  .object({
    companies: z.array(companySchema).default([]),
    idols: z.array(idolSchema).default([]),
    groups: z.array(groupSchema).default([]),
  })
  .strict()
  .superRefine((file, ctx) => {
    flagDuplicates(file.companies, (c) => c.name, "companies", "name", ctx);
    flagDuplicates(file.idols, (i) => i.slug, "idols", "slug", ctx);
    flagDuplicates(file.groups, (g) => g.slug, "groups", "slug", ctx);
  });

export type ImportFile = z.infer<typeof importFileSchema>;

function flagDuplicates<T>(
  items: T[],
  key: (item: T) => string,
  list: string,
  field: string,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  items.forEach((item, i) => {
    const k = key(item);
    if (seen.has(k)) {
      ctx.addIssue({ code: "custom", message: `"${k}" appears more than once`, path: [list, i, field] });
    }
    seen.add(k);
  });
}

/** Zod issues as `groups[0].members[2].joinDate: must be a date written YYYY-MM-DD`. */
export function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path
      .map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? p : `.${p}`))
      .join("");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}

// --- Import ------------------------------------------------------------------

/** Problems that need the database to find: unknown references, parent loops. */
export class ImportError extends Error {
  constructor(readonly problems: string[]) {
    super(`Import failed:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ImportError";
  }
}

interface Counts {
  created: number;
  updated: number;
}

export interface ImportSummary {
  companies: Counts;
  idols: Counts;
  groups: Counts;
  memberships: Counts & { removed: number };
  /** Things that imported fine but are probably mistakes. */
  warnings: string[];
}

class DryRunRollback extends Error {}

/**
 * Writes `file` to the database in one transaction. With `dryRun`, does all of
 * the work and then rolls it back, so the summary shows what would change.
 */
export async function importIdolData(
  prisma: PrismaClient,
  file: ImportFile,
  options: { dryRun?: boolean } = {},
): Promise<ImportSummary> {
  const summary: ImportSummary = {
    companies: { created: 0, updated: 0 },
    idols: { created: 0, updated: 0 },
    groups: { created: 0, updated: 0 },
    memberships: { created: 0, updated: 0, removed: 0 },
    warnings: [],
  };
  try {
    await prisma.$transaction(
      async (tx) => {
        await checkReferences(tx, file);
        await writeCompanies(tx, file.companies, summary);
        await writeIdols(tx, file.idols, summary);
        await writeGroups(tx, file.groups, summary);
        if (options.dryRun) throw new DryRunRollback();
      },
      // Imports are sequential round-trips; Prisma's 5s default is for requests.
      { maxWait: 10_000, timeout: 10 * 60_000 },
    );
  } catch (err) {
    if (!(err instanceof DryRunRollback)) throw err;
  }
  return summary;
}

// Everything the file points at must exist, either in the file itself or
// already in the database. Checked up front so every bad reference is reported
// at once, rather than the first one surfacing as a foreign-key error.
async function checkReferences(tx: Tx, file: ImportFile): Promise<void> {
  const problems: string[] = [];

  const countries = new Set<string>();
  for (const idol of file.idols) {
    if (idol.birthCountry) countries.add(idol.birthCountry);
    idol.nationalities?.forEach((c) => countries.add(c));
  }
  const knownCountries = await tx.country.findMany({ where: { code: { in: [...countries] } } });
  for (const code of missing(
    countries,
    knownCountries.map((c) => c.code),
  )) {
    problems.push(`unknown country code "${code}"`);
  }

  const positions = new Set(
    file.groups.flatMap((g) => g.members ?? []).flatMap((m) => (m.positions ?? []).map((p) => p.position)),
  );
  const knownPositions = await tx.position.findMany({ where: { code: { in: [...positions] } } });
  for (const code of missing(
    positions,
    knownPositions.map((p) => p.code),
  )) {
    problems.push(`unknown position "${code}"`);
  }

  const companyRefs = new Set([
    ...file.companies.flatMap((c) => (c.parent ? [c.parent] : [])),
    ...file.groups.flatMap((g) => (g.companies ?? []).map((c) => c.company)),
  ]);
  const inFileCompanies = file.companies.map((c) => c.name);
  const dbCompanies = await tx.company.findMany({ where: { name: { in: [...companyRefs] } } });
  for (const name of missing(companyRefs, [...inFileCompanies, ...dbCompanies.map((c) => c.name)])) {
    problems.push(`unknown company "${name}" (add it under "companies")`);
  }

  const idolRefs = new Set(file.groups.flatMap((g) => (g.members ?? []).map((m) => m.idol)));
  const dbIdols = await tx.idol.findMany({ where: { slug: { in: [...idolRefs] } }, select: { slug: true } });
  for (const s of missing(idolRefs, [...file.idols.map((i) => i.slug), ...dbIdols.map((i) => i.slug)])) {
    problems.push(`unknown idol "${s}" (add it under "idols")`);
  }

  const groupRefs = new Set(file.groups.flatMap((g) => (g.parent ? [g.parent] : [])));
  const dbGroups = await tx.group.findMany({
    where: { slug: { in: [...groupRefs] } },
    select: { slug: true },
  });
  for (const s of missing(groupRefs, [...file.groups.map((g) => g.slug), ...dbGroups.map((g) => g.slug)])) {
    problems.push(`unknown parent group "${s}"`);
  }

  if (problems.length > 0) throw new ImportError(problems);
}

function missing(wanted: Set<string>, found: string[]): string[] {
  const have = new Set(found);
  return [...wanted].filter((w) => !have.has(w));
}

async function writeCompanies(tx: Tx, companies: ImportFile["companies"], summary: ImportSummary) {
  // Two passes, so a company can name a parent that appears later in the file.
  const ids = new Map<string, string>();
  for (const c of companies) {
    const existing = await tx.company.findUnique({ where: { name: c.name } });
    const data = { name: c.name, nativeName: c.nativeName ?? null };
    const row = existing
      ? await tx.company.update({ where: { id: existing.id }, data })
      : await tx.company.create({ data });
    summary.companies[existing ? "updated" : "created"]++;
    ids.set(c.name, row.id);
  }

  for (const c of companies) {
    const parentCompanyId = c.parent ? await companyId(tx, c.parent) : null;
    await tx.company.update({ where: { id: ids.get(c.name)! }, data: { parentCompanyId } });
  }

  for (const c of companies) {
    await assertNoParentLoop(ids.get(c.name)!, `company "${c.name}"`, async (id) => {
      const row = await tx.company.findUniqueOrThrow({ where: { id }, select: { parentCompanyId: true } });
      return row.parentCompanyId;
    });
  }
}

async function writeIdols(tx: Tx, idols: ImportFile["idols"], summary: ImportSummary) {
  for (const i of idols) {
    const data = {
      slug: i.slug,
      stageName: i.stageName,
      nativeStageName: i.nativeStageName ?? null,
      familyName: i.familyName ?? null,
      givenName: i.givenName,
      nativeFamilyName: i.nativeFamilyName ?? null,
      nativeGivenName: i.nativeGivenName ?? null,
      birthDate: dateOrNull(i.birthDate),
      birthCity: i.birthCity ?? null,
      birthCountryCode: i.birthCountry ?? null,
      gender: i.gender,
    };
    const existing = await tx.idol.findUnique({ where: { slug: i.slug }, select: { id: true } });
    const { id } = existing
      ? await tx.idol.update({ where: { id: existing.id }, data })
      : await tx.idol.create({ data });
    summary.idols[existing ? "updated" : "created"]++;

    if (i.nationalities) {
      const codes = [...new Set(i.nationalities)];
      await tx.idolNationality.deleteMany({ where: { idolId: id, countryCode: { notIn: codes } } });
      await tx.idolNationality.createMany({
        data: codes.map((countryCode) => ({ idolId: id, countryCode })),
        skipDuplicates: true,
      });
    }
    if (i.aliases) {
      const aliases = [...new Set(i.aliases)];
      await tx.idolAlias.deleteMany({ where: { idolId: id, alias: { notIn: aliases } } });
      await tx.idolAlias.createMany({
        data: aliases.map((alias) => ({ idolId: id, alias })),
        skipDuplicates: true,
      });
    }
  }
}

async function writeGroups(tx: Tx, groups: ImportFile["groups"], summary: ImportSummary) {
  // Pass 1: the groups themselves, so pass 2 can point sub-units at a parent
  // that appears later in the file.
  const ids = new Map<string, string>();
  for (const g of groups) {
    const data = {
      slug: g.slug,
      name: g.name,
      nativeName: g.nativeName ?? null,
      debutDate: dateOrNull(g.debutDate),
      disbandDate: dateOrNull(g.disbandDate),
    };
    const existing = await tx.group.findUnique({ where: { slug: g.slug }, select: { id: true } });
    const { id } = existing
      ? await tx.group.update({ where: { id: existing.id }, data })
      : await tx.group.create({ data });
    summary.groups[existing ? "updated" : "created"]++;
    ids.set(g.slug, id);
  }

  // Pass 2: parents, then everything hanging off each group.
  for (const g of groups) {
    const id = ids.get(g.slug)!;
    const parentGroupId = g.parent
      ? (ids.get(g.parent) ?? (await tx.group.findUniqueOrThrow({ where: { slug: g.parent } })).id)
      : null;
    await tx.group.update({ where: { id }, data: { parentGroupId } });

    if (g.aliases) {
      const aliases = [...new Set(g.aliases)];
      await tx.groupAlias.deleteMany({ where: { groupId: id, alias: { notIn: aliases } } });
      await tx.groupAlias.createMany({
        data: aliases.map((alias) => ({ groupId: id, alias })),
        skipDuplicates: true,
      });
    }

    if (g.companies) {
      // Replaced wholesale: nothing refers to these rows, so there are no ids
      // worth keeping stable.
      await tx.groupCompany.deleteMany({ where: { groupId: id } });
      for (const c of g.companies) {
        await tx.groupCompany.create({
          data: {
            groupId: id,
            companyId: await companyId(tx, c.company),
            startDate: dateOrNull(c.startDate),
            endDate: dateOrNull(c.endDate),
          },
        });
      }
    }

    if (g.members) await syncMembers(tx, id, g.members, summary);
  }

  for (const g of groups) {
    await assertNoParentLoop(ids.get(g.slug)!, `group "${g.slug}"`, async (id) => {
      const row = await tx.group.findUniqueOrThrow({ where: { id }, select: { parentGroupId: true } });
      return row.parentGroupId;
    });
  }

  // Either side can break the rule: a sub-unit gaining a member, or its main
  // group losing one. So check every imported sub-unit, and every sub-unit of
  // an imported group.
  const subUnits = await tx.group.findMany({
    where: {
      parentGroupId: { not: null },
      OR: [{ id: { in: [...ids.values()] } }, { parentGroupId: { in: [...ids.values()] } }],
    },
    select: { slug: true },
    orderBy: { slug: "asc" },
  });
  for (const unit of subUnits) await warnMissingFromParent(tx, unit.slug, summary);
}

// Memberships are matched on (idol, joinDate) rather than replaced, so their
// ids stay put across re-imports for anything that comes to reference them.
async function syncMembers(
  tx: Tx,
  groupId: string,
  members: NonNullable<ImportFile["groups"][number]["members"]>,
  summary: ImportSummary,
) {
  const idols = await tx.idol.findMany({
    where: { slug: { in: members.map((m) => m.idol) } },
    select: { id: true, slug: true },
  });
  const idolIds = new Map(idols.map((i) => [i.slug, i.id]));
  const existing = await tx.groupMembership.findMany({ where: { groupId } });
  const kept = new Set<string>();

  for (const m of members) {
    const idolId = idolIds.get(m.idol)!;
    const joinDate = m.joinDate ?? null;
    const match = existing.find((e) => e.idolId === idolId && dateString(e.joinDate) === joinDate);
    const data = { idolId, groupId, joinDate: dateOrNull(m.joinDate), leaveDate: dateOrNull(m.leaveDate) };
    const { id } = match
      ? await tx.groupMembership.update({ where: { id: match.id }, data })
      : await tx.groupMembership.create({ data });
    summary.memberships[match ? "updated" : "created"]++;
    kept.add(id);

    if (m.positions) {
      await tx.membershipPosition.deleteMany({ where: { membershipId: id } });
      await tx.membershipPosition.createMany({
        data: m.positions.map((p) => ({
          membershipId: id,
          positionCode: p.position,
          startDate: dateOrNull(p.startDate),
          endDate: dateOrNull(p.endDate),
        })),
      });
    }
  }

  const stale = existing.filter((e) => !kept.has(e.id)).map((e) => e.id);
  if (stale.length > 0) {
    await tx.groupMembership.deleteMany({ where: { id: { in: stale } } });
    summary.memberships.removed += stale.length;
  }
}

// Sub-unit members are meant to be recorded in the main group too (see the
// Group model). Not an error — the main group's list may simply not be in this
// file yet — but worth saying.
async function warnMissingFromParent(tx: Tx, slug: string, summary: ImportSummary) {
  const unit = await tx.group.findUniqueOrThrow({
    where: { slug },
    select: {
      parentGroup: { select: { slug: true, memberships: { select: { idolId: true } } } },
      memberships: { select: { idol: { select: { id: true, slug: true } } } },
    },
  });
  if (!unit.parentGroup) return;
  const inParent = new Set(unit.parentGroup.memberships.map((m) => m.idolId));
  const absent = [
    ...new Set(unit.memberships.filter((m) => !inParent.has(m.idol.id)).map((m) => m.idol.slug)),
  ];
  if (absent.length > 0) {
    summary.warnings.push(
      `sub-unit "${slug}" has members not in its main group "${unit.parentGroup.slug}": ${absent.join(", ")}`,
    );
  }
}

async function companyId(tx: Tx, name: string): Promise<string> {
  return (await tx.company.findUniqueOrThrow({ where: { name }, select: { id: true } })).id;
}

// The database stops a row being its own parent, but not a longer loop
// (A → B → A). Walks up from `id` and fails if it comes back round.
async function assertNoParentLoop(
  id: string,
  label: string,
  parentOf: (id: string) => Promise<string | null>,
): Promise<void> {
  const seen = new Set([id]);
  for (let at = await parentOf(id); at !== null; at = await parentOf(at)) {
    if (seen.has(at)) throw new ImportError([`${label} is part of a parent loop`]);
    seen.add(at);
  }
}

// --- Dates -------------------------------------------------------------------

// @db.Date columns take a JS Date and keep only its UTC calendar day, so a
// "YYYY-MM-DD" is pinned to UTC midnight to come back out unchanged.
function toDate(s: string): Date {
  return new Date(`${s}T00:00:00Z`);
}

function dateOrNull(s: string | null | undefined): Date | null {
  return s == null ? null : toDate(s);
}

function dateString(d: Date | null): string | null {
  return d === null ? null : d.toISOString().slice(0, 10);
}
