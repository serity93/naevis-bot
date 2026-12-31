// Adding idols, acts and memberships one at a time, for the admin portal.
//
// Each change is built as a small import file and goes through the same
// validation and import as `npm run idols:import`, so the portal can't store
// anything the data file couldn't hold, and the rules (date order, solo acts,
// parent loops) live in one place. The import updates whatever its slugs
// match, so every add here first checks that the slug is new: an "add" must
// never quietly overwrite an existing idol or act.

import { ActKind, Gender, type PrismaClient } from "@prisma/client";
import { exportActBySlug, type ExportedAct } from "./exportData.js";
import {
  describeIssues,
  ImportError,
  importFileSchema,
  importIdolData,
  type ImportFile,
} from "./importData.js";

export type AddResult = { ok: true; slug: string; warnings: string[] } | { ok: false; problems: string[] };

// Lowercase ASCII letters, digits and single hyphens: accents are stripped,
// anything else becomes a hyphen. Empty when nothing usable is left, as with a
// name written only in Hangul.
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// The import file's convention: stage name and birth year, e.g. "nova-2001",
// which keeps two idols with one stage name apart.
export function suggestIdolSlug(stageName: string, birthDate: string | undefined): string {
  const base = slugify(stageName);
  const year = birthDate?.slice(0, 4);
  return base && year ? `${base}-${year}` : base;
}

export interface IdolFields {
  slug?: string;
  stageName: string;
  nativeStageName?: string;
  familyName?: string;
  givenName: string;
  nativeFamilyName?: string;
  nativeGivenName?: string;
  birthDate?: string;
  birthCity?: string;
  birthCountry?: string;
  gender: string;
  nationalities: string[];
  aliases: string[];
}

export interface MembershipFields {
  actSlug: string;
  joinDate?: string;
  leaveDate?: string;
}

export interface ActFields {
  slug?: string;
  kind: string;
  name: string;
  nativeName?: string;
  debutDate?: string;
  disbandDate?: string;
  parent?: string;
  deezerArtistId?: number;
  aliases: string[];
  // A solo act's one member, an idol who already exists.
  soloist?: string;
}

// Validates and imports a file built by one of the adds below.
async function runImport(prisma: PrismaClient, raw: unknown, slug: string): Promise<AddResult> {
  const parsed = importFileSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, problems: describeIssues(parsed.error) };
  try {
    const summary = await importIdolData(prisma, parsed.data);
    return { ok: true, slug, warnings: summary.warnings };
  } catch (err) {
    if (err instanceof ImportError) return { ok: false, problems: err.problems };
    throw err;
  }
}

// The act as stored, with one more member appended: the import replaces an
// act's member list with the one it's given, so it has to be the whole list.
async function actWithNewMember(
  prisma: PrismaClient,
  idolSlug: string,
  membership: MembershipFields,
): Promise<{ act: ExportedAct } | { problem: string }> {
  const act = await exportActBySlug(prisma, membership.actSlug);
  if (!act) return { problem: `There's no act with the slug "${membership.actSlug}".` };
  const joinDate = membership.joinDate ?? null;
  if (act.members?.some((m) => m.idol === idolSlug && (m.joinDate ?? null) === joinDate)) {
    return {
      problem: `${idolSlug} is already in ${act.name}${joinDate ? ` from ${joinDate}` : ""}.`,
    };
  }
  const member = { idol: idolSlug, joinDate: membership.joinDate, leaveDate: membership.leaveDate };
  return { act: { ...act, members: [...(act.members ?? []), member] } };
}

export async function addIdol(
  prisma: PrismaClient,
  fields: IdolFields,
  membership: MembershipFields | null,
): Promise<AddResult> {
  const slug = fields.slug || suggestIdolSlug(fields.stageName, fields.birthDate);
  if (!slug) return { ok: false, problems: ["Couldn't make a slug from the stage name. Type one in."] };

  const taken = await prisma.idol.findUnique({ where: { slug }, select: { stageName: true } });
  if (taken) {
    return {
      ok: false,
      problems: [`The slug "${slug}" already belongs to ${taken.stageName}. Pick another.`],
    };
  }

  const file: ImportFile = {
    companies: [],
    idols: [
      {
        ...fields,
        slug,
        gender: fields.gender as Gender,
        nationalities: fields.nationalities,
        aliases: fields.aliases,
      },
    ],
    acts: [],
  };
  if (membership) {
    const withMember = await actWithNewMember(prisma, slug, membership);
    if ("problem" in withMember) return { ok: false, problems: [withMember.problem] };
    file.acts.push(withMember.act);
  }
  return runImport(prisma, file, slug);
}

export async function addAct(prisma: PrismaClient, fields: ActFields): Promise<AddResult> {
  const slug = fields.slug || slugify(fields.name);
  if (!slug) return { ok: false, problems: ["Couldn't make a slug from the name. Type one in."] };

  const taken = await prisma.act.findUnique({ where: { slug }, select: { name: true } });
  if (taken) {
    return { ok: false, problems: [`The slug "${slug}" already belongs to ${taken.name}. Pick another.`] };
  }

  const solo = fields.kind === ActKind.SOLO;
  if (solo && !fields.soloist) return { ok: false, problems: ["Pick the idol this solo act belongs to."] };
  if (fields.soloist) {
    const idol = await prisma.idol.findUnique({ where: { slug: fields.soloist }, select: { id: true } });
    if (!idol) return { ok: false, problems: [`There's no idol with the slug "${fields.soloist}".`] };
  }

  const { soloist, ...rest } = fields;
  return runImport(
    prisma,
    {
      companies: [],
      idols: [],
      acts: [
        {
          ...rest,
          slug,
          kind: fields.kind as ActKind,
          // Founding members join on the debut date, by the import file's convention.
          members: solo && soloist ? [{ idol: soloist, joinDate: fields.debutDate }] : [],
        },
      ],
    },
    slug,
  );
}

// An idol who already exists joining an act that already exists: a new group,
// a sub-unit, or rejoining after leaving.
export async function addMembership(
  prisma: PrismaClient,
  idolSlug: string,
  membership: MembershipFields,
): Promise<AddResult> {
  const idol = await prisma.idol.findUnique({ where: { slug: idolSlug }, select: { id: true } });
  if (!idol) return { ok: false, problems: [`There's no idol with the slug "${idolSlug}".`] };
  const withMember = await actWithNewMember(prisma, idolSlug, membership);
  if ("problem" in withMember) return { ok: false, problems: [withMember.problem] };
  return runImport(prisma, { companies: [], idols: [], acts: [withMember.act] }, idolSlug);
}
