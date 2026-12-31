// The database written back out in the import file's format (see
// importData.ts), so whatever the admin portal adds can go back into the data
// file and a later import doesn't undo it.
//
// Re-importing an export changes nothing: every field is written out, and an
// optional field that's null is left out, which the import also reads as null.
// Lists are left out when empty, which the import reads as "keep what's
// stored", and what's stored is that same empty list. An act's members are the
// exception and always written, because adding a member works by exporting the
// act, appending to its members and importing it again.
//
// The import file's `notes` aren't stored, so an export has none.

import type { Prisma, PrismaClient } from "@prisma/client";
import type { ImportFile } from "./importData.js";

type Db = PrismaClient | Prisma.TransactionClient;

type ExportedCompany = ImportFile["companies"][number];
type ExportedIdol = ImportFile["idols"][number];
export type ExportedAct = ImportFile["acts"][number];
type ExportedMember = NonNullable<ExportedAct["members"]>[number];

function dateString(d: Date | null): string | null {
  return d === null ? null : d.toISOString().slice(0, 10);
}

// Drops null and undefined fields, so the file reads like a hand-written one.
function compact<T extends object>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== null && v !== undefined)) as T;
}

function nonEmpty<T>(list: T[]): T[] | undefined {
  return list.length > 0 ? list : undefined;
}

const byString =
  <T>(key: (item: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

// Unknown dates sort last, so founding members come first.
function compareDates(a: string | null | undefined, b: string | null | undefined): number {
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

const actSelect = {
  slug: true,
  kind: true,
  name: true,
  nativeName: true,
  debutDate: true,
  disbandDate: true,
  deezerArtistId: true,
  parentAct: { select: { slug: true } },
  aliases: { select: { alias: true } },
  companies: {
    select: { startDate: true, endDate: true, company: { select: { name: true } } },
  },
  memberships: {
    select: {
      joinDate: true,
      leaveDate: true,
      idol: { select: { slug: true } },
      positions: { select: { positionCode: true, startDate: true, endDate: true } },
    },
  },
} satisfies Prisma.ActSelect;

type ActRow = Prisma.ActGetPayload<{ select: typeof actSelect }>;

function exportAct(act: ActRow): ExportedAct {
  const companies = act.companies
    .map((c) =>
      compact({
        company: c.company.name,
        startDate: dateString(c.startDate),
        endDate: dateString(c.endDate),
      }),
    )
    .sort((a, b) => compareDates(a.startDate, b.startDate));

  const members: ExportedMember[] = act.memberships
    .map((m) =>
      compact({
        idol: m.idol.slug,
        joinDate: dateString(m.joinDate),
        leaveDate: dateString(m.leaveDate),
        positions: nonEmpty(
          m.positions
            .map((p) =>
              compact({
                position: p.positionCode,
                startDate: dateString(p.startDate),
                endDate: dateString(p.endDate),
              }),
            )
            .sort(
              (a, b) => compareDates(a.startDate, b.startDate) || byString<typeof a>((p) => p.position)(a, b),
            ),
        ),
      }),
    )
    .sort((a, b) => compareDates(a.joinDate, b.joinDate) || byString<ExportedMember>((m) => m.idol)(a, b));

  return compact({
    slug: act.slug,
    kind: act.kind,
    name: act.name,
    nativeName: act.nativeName,
    debutDate: dateString(act.debutDate),
    disbandDate: dateString(act.disbandDate),
    parent: act.parentAct?.slug ?? null,
    deezerArtistId: act.deezerArtistId,
    aliases: nonEmpty(act.aliases.map((a) => a.alias).sort()),
    companies: nonEmpty(companies),
    members,
  });
}

/** One act as the import file would list it, or null if there's no such act. */
export async function exportActBySlug(db: Db, slug: string): Promise<ExportedAct | null> {
  const act = await db.act.findUnique({ where: { slug }, select: actSelect });
  return act ? exportAct(act) : null;
}

/** Everything the import file can hold, sorted so two exports diff cleanly. */
export async function exportIdolData(db: Db): Promise<ImportFile> {
  const [companies, idols, acts] = await Promise.all([
    db.company.findMany({
      select: { name: true, nativeName: true, parentCompany: { select: { name: true } } },
      orderBy: { name: "asc" },
    }),
    db.idol.findMany({
      select: {
        slug: true,
        stageName: true,
        nativeStageName: true,
        familyName: true,
        givenName: true,
        nativeFamilyName: true,
        nativeGivenName: true,
        birthDate: true,
        birthCity: true,
        birthCountryCode: true,
        gender: true,
        nationalities: { select: { countryCode: true } },
        aliases: { select: { alias: true } },
      },
      orderBy: { slug: "asc" },
    }),
    db.act.findMany({ select: actSelect, orderBy: { slug: "asc" } }),
  ]);

  return {
    companies: companies.map((c): ExportedCompany =>
      compact({ name: c.name, nativeName: c.nativeName, parent: c.parentCompany?.name ?? null }),
    ),
    idols: idols.map((i): ExportedIdol =>
      compact({
        slug: i.slug,
        stageName: i.stageName,
        nativeStageName: i.nativeStageName,
        familyName: i.familyName,
        givenName: i.givenName,
        nativeFamilyName: i.nativeFamilyName,
        nativeGivenName: i.nativeGivenName,
        birthDate: dateString(i.birthDate),
        birthCity: i.birthCity,
        birthCountry: i.birthCountryCode,
        gender: i.gender,
        nationalities: nonEmpty(i.nationalities.map((n) => n.countryCode).sort()),
        aliases: nonEmpty(i.aliases.map((a) => a.alias).sort()),
      }),
    ),
    acts: acts.map(exportAct),
  };
}
