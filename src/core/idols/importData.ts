// Bulk import of idols, acts and companies from a JSON document — the shape is
// `importFileSchema` below, and data/idols.example.json shows one in full. An
// act is a group, a sub-unit, or one idol's solo career (kind SOLO).
//
// Safe to re-run. Idols and acts are matched on slug, companies on name: a
// match is updated, anything else is created. Each one listed in the file
// replaces what's stored for it — an optional field left out is cleared. Lists
// on it (aliases, nationalities, companies, members, positions) are the
// exception: leave one out and the stored list is untouched; give one, even
// empty, and the stored list is made to match it. Nothing absent from the file
// is touched or deleted.
//
// The whole import is one transaction, so a failure part-way writes nothing.

import { ActKind, Gender, type Prisma, type PrismaClient } from "@prisma/client";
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

// Free text for whoever maintains the file, such as a value still to verify.
// Accepted on every record and never stored.
const notes = z.string().optional();

// ISO dates compare correctly as strings.
function inOrder(start: string | null | undefined, end: string | null | undefined): boolean {
  return start == null || end == null || end >= start;
}

const companySchema = z
  .object({
    name: text,
    nativeName: optionalText,
    parent: optionalText, // another company's name
    notes,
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
    notes,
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
    notes,
  })
  .strict()
  .refine((m) => inOrder(m.joinDate, m.leaveDate), {
    message: "leaveDate is before joinDate",
    path: ["leaveDate"],
  });

const actCompanySchema = z
  .object({ company: text, startDate: optionalDate, endDate: optionalDate, notes })
  .strict()
  .refine((c) => inOrder(c.startDate, c.endDate), {
    message: "endDate is before startDate",
    path: ["endDate"],
  });

const actSchema = z
  .object({
    slug,
    kind: z.nativeEnum(ActKind).default(ActKind.GROUP),
    name: text,
    nativeName: optionalText,
    debutDate: optionalDate,
    disbandDate: optionalDate,
    parent: slug.nullish(), // the main group's slug, for a sub-unit
    // The number in the act's deezer.com/artist/ address, for song games.
    deezerArtistId: z.number().int().positive().max(2_147_483_647).nullish(),
    aliases: z.array(text).optional(),
    companies: z.array(actCompanySchema).optional(),
    members: z.array(memberSchema).optional(),
    notes,
  })
  .strict()
  .superRefine((a, ctx) => {
    if (!inOrder(a.debutDate, a.disbandDate)) {
      ctx.addIssue({ code: "custom", message: "disbandDate is before debutDate", path: ["disbandDate"] });
    }
    if (a.parent === a.slug) {
      ctx.addIssue({ code: "custom", message: "an act can't be its own parent", path: ["parent"] });
    }
    if (a.companies && a.companies.filter((c) => c.endDate == null).length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "more than one current company (only one entry may have no endDate)",
        path: ["companies"],
      });
    }
    const seen = new Set<string>();
    a.members?.forEach((m, i) => {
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

    if (a.kind === ActKind.SOLO) {
      if (a.parent) {
        ctx.addIssue({
          code: "custom",
          message: "a solo act can't have a parent — a solo career isn't a sub-unit",
          path: ["parent"],
        });
      }
      // The same idol may appear more than once (a solo career that paused and
      // resumed); a second person may not.
      if (a.members && new Set(a.members.map((m) => m.idol)).size > 1) {
        ctx.addIssue({ code: "custom", message: "a solo act has only one member", path: ["members"] });
      }
      a.members?.forEach((m, i) => {
        if (m.positions?.length) {
          ctx.addIssue({
            code: "custom",
            message: "solo acts don't have positions",
            path: ["members", i, "positions"],
          });
        }
      });
    }
  });

export const importFileSchema = z
  .object({
    companies: z.array(companySchema).default([]),
    idols: z.array(idolSchema).default([]),
    acts: z.array(actSchema).default([]),
  })
  .strict()
  .superRefine((file, ctx) => {
    flagDuplicates(file.companies, (c) => c.name, "companies", "name", ctx);
    flagDuplicates(file.idols, (i) => i.slug, "idols", "slug", ctx);
    flagDuplicates(file.acts, (a) => a.slug, "acts", "slug", ctx);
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

/** Zod issues as `acts[0].members[2].joinDate: must be a date written YYYY-MM-DD`. */
export function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path
      .map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? p : `.${p}`))
      .join("");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}

// --- Import ------------------------------------------------------------------

/**
 * Problems that need the database to find: unknown references, parent loops,
 * and rules that only break once the file is combined with what's stored.
 */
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
  acts: Counts;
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
    acts: { created: 0, updated: 0 },
    memberships: { created: 0, updated: 0, removed: 0 },
    warnings: [],
  };
  try {
    await prisma.$transaction(
      async (tx) => {
        await checkReferences(tx, file);
        await writeCompanies(tx, file.companies, summary);
        await writeIdols(tx, file.idols, summary);
        await writeActs(tx, file.acts, summary);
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
    file.acts.flatMap((a) => a.members ?? []).flatMap((m) => (m.positions ?? []).map((p) => p.position)),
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
    ...file.acts.flatMap((a) => (a.companies ?? []).map((c) => c.company)),
  ]);
  const inFileCompanies = file.companies.map((c) => c.name);
  const dbCompanies = await tx.company.findMany({ where: { name: { in: [...companyRefs] } } });
  for (const name of missing(companyRefs, [...inFileCompanies, ...dbCompanies.map((c) => c.name)])) {
    problems.push(`unknown company "${name}" (add it under "companies")`);
  }

  const idolRefs = new Set(file.acts.flatMap((a) => (a.members ?? []).map((m) => m.idol)));
  const dbIdols = await tx.idol.findMany({ where: { slug: { in: [...idolRefs] } }, select: { slug: true } });
  for (const s of missing(idolRefs, [...file.idols.map((i) => i.slug), ...dbIdols.map((i) => i.slug)])) {
    problems.push(`unknown idol "${s}" (add it under "idols")`);
  }

  const actRefs = new Set(file.acts.flatMap((a) => (a.parent ? [a.parent] : [])));
  const dbActs = await tx.act.findMany({ where: { slug: { in: [...actRefs] } }, select: { slug: true } });
  for (const s of missing(actRefs, [...file.acts.map((a) => a.slug), ...dbActs.map((a) => a.slug)])) {
    problems.push(`unknown parent act "${s}"`);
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

async function writeActs(tx: Tx, acts: ImportFile["acts"], summary: ImportSummary) {
  // Pass 1: the acts themselves, so pass 2 can point sub-units at a parent
  // that appears later in the file.
  const ids = new Map<string, string>();
  for (const a of acts) {
    const data = {
      slug: a.slug,
      kind: a.kind,
      name: a.name,
      nativeName: a.nativeName ?? null,
      debutDate: dateOrNull(a.debutDate),
      disbandDate: dateOrNull(a.disbandDate),
      deezerArtistId: a.deezerArtistId ?? null,
      // Cleared here and set in pass 2, so an act turning SOLO never sits with
      // a stale parent long enough to trip the database's check.
      parentActId: null,
    };
    const existing = await tx.act.findUnique({ where: { slug: a.slug }, select: { id: true } });
    const { id } = existing
      ? await tx.act.update({ where: { id: existing.id }, data })
      : await tx.act.create({ data });
    summary.acts[existing ? "updated" : "created"]++;
    ids.set(a.slug, id);
  }

  // Pass 2: parents, then everything hanging off each act.
  for (const a of acts) {
    const id = ids.get(a.slug)!;
    const parentActId = a.parent
      ? (ids.get(a.parent) ?? (await tx.act.findUniqueOrThrow({ where: { slug: a.parent } })).id)
      : null;
    await tx.act.update({ where: { id }, data: { parentActId } });

    if (a.aliases) {
      const aliases = [...new Set(a.aliases)];
      await tx.actAlias.deleteMany({ where: { actId: id, alias: { notIn: aliases } } });
      await tx.actAlias.createMany({
        data: aliases.map((alias) => ({ actId: id, alias })),
        skipDuplicates: true,
      });
    }

    if (a.companies) {
      // Replaced wholesale: nothing refers to these rows, so there are no ids
      // worth keeping stable.
      await tx.actCompany.deleteMany({ where: { actId: id } });
      for (const c of a.companies) {
        await tx.actCompany.create({
          data: {
            actId: id,
            companyId: await companyId(tx, c.company),
            startDate: dateOrNull(c.startDate),
            endDate: dateOrNull(c.endDate),
          },
        });
      }
    }

    if (a.members) await syncMembers(tx, id, a.members, summary);
  }

  for (const a of acts) {
    await assertNoParentLoop(ids.get(a.slug)!, `act "${a.slug}"`, async (id) => {
      const row = await tx.act.findUniqueOrThrow({ where: { id }, select: { parentActId: true } });
      return row.parentActId;
    });
  }

  await checkSoloActs(tx, [...ids.values()], summary);

  // Either side can break the rule: a sub-unit gaining a member, or its main
  // group losing one. So check every imported sub-unit, and every sub-unit of
  // an imported act.
  const subUnits = await tx.act.findMany({
    where: {
      parentActId: { not: null },
      OR: [{ id: { in: [...ids.values()] } }, { parentActId: { in: [...ids.values()] } }],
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
  actId: string,
  members: NonNullable<ImportFile["acts"][number]["members"]>,
  summary: ImportSummary,
) {
  const idols = await tx.idol.findMany({
    where: { slug: { in: members.map((m) => m.idol) } },
    select: { id: true, slug: true },
  });
  const idolIds = new Map(idols.map((i) => [i.slug, i.id]));
  const existing = await tx.actMembership.findMany({ where: { actId } });
  const kept = new Set<string>();

  for (const m of members) {
    const idolId = idolIds.get(m.idol)!;
    const joinDate = m.joinDate ?? null;
    const match = existing.find((e) => e.idolId === idolId && dateString(e.joinDate) === joinDate);
    const data = { idolId, actId, joinDate: dateOrNull(m.joinDate), leaveDate: dateOrNull(m.leaveDate) };
    const { id } = match
      ? await tx.actMembership.update({ where: { id: match.id }, data })
      : await tx.actMembership.create({ data });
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
    await tx.actMembership.deleteMany({ where: { id: { in: stale } } });
    summary.memberships.removed += stale.length;
  }
}

// The solo rules that span rows, checked against what's stored once the file
// is written: the file alone can't see an act that kept its stored members or
// sub-units because it left those lists out.
async function checkSoloActs(tx: Tx, actIds: string[], summary: ImportSummary) {
  const problems: string[] = [];
  const touched = await tx.act.findMany({
    where: { id: { in: actIds } },
    select: {
      slug: true,
      kind: true,
      parentAct: { select: { slug: true, kind: true } },
      subUnits: { select: { slug: true } },
      memberships: { select: { idolId: true, _count: { select: { positions: true } } } },
    },
    orderBy: { slug: "asc" },
  });

  for (const act of touched) {
    if (act.parentAct?.kind === ActKind.SOLO) {
      problems.push(`act "${act.slug}" has solo act "${act.parentAct.slug}" as its parent`);
    }
    if (act.kind !== ActKind.SOLO) continue;

    if (act.subUnits.length > 0) {
      problems.push(`solo act "${act.slug}" has sub-units: ${act.subUnits.map((u) => u.slug).join(", ")}`);
    }
    const people = new Set(act.memberships.map((m) => m.idolId));
    if (people.size > 1) problems.push(`solo act "${act.slug}" has ${people.size} members`);
    if (act.memberships.some((m) => m._count.positions > 0)) {
      problems.push(`solo act "${act.slug}" has positions, which solo acts don't have`);
    }
    if (people.size === 0) summary.warnings.push(`solo act "${act.slug}" has no member yet`);
  }

  if (problems.length > 0) throw new ImportError(problems);
}

// Sub-unit members are meant to be recorded in the main group too (see the
// Act model). Not an error — the main group's list may simply not be in this
// file yet — but worth saying.
async function warnMissingFromParent(tx: Tx, slug: string, summary: ImportSummary) {
  const unit = await tx.act.findUniqueOrThrow({
    where: { slug },
    select: {
      parentAct: { select: { slug: true, memberships: { select: { idolId: true } } } },
      memberships: { select: { idol: { select: { id: true, slug: true } } } },
    },
  });
  if (!unit.parentAct) return;
  const inParent = new Set(unit.parentAct.memberships.map((m) => m.idolId));
  const absent = [
    ...new Set(unit.memberships.filter((m) => !inParent.has(m.idol.id)).map((m) => m.idol.slug)),
  ];
  if (absent.length > 0) {
    summary.warnings.push(
      `sub-unit "${slug}" has members not in its main group "${unit.parentAct.slug}": ${absent.join(", ")}`,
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
