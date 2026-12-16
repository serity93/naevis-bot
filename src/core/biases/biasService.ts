import type { Platform } from "@prisma/client";
import { prisma } from "../../db/client.js";
import {
  buildBiasListParts,
  compareSeniority,
  formatBiasMessages,
  isEmptyBiasList,
  sharedBiasPicks,
  type BiasAct,
  type BiasActMember,
  type BiasPick,
} from "./format.js";

// Every act that has at least one member on record, with its members oldest
// first. An act with no members yet (a sub-unit the idol data hasn't filled
// in) has nobody to pick, so it's left out. Small enough — a few hundred
// memberships — to load whole for each command rather than cache.
export async function loadBiasActs(): Promise<BiasAct[]> {
  const acts = await prisma.act.findMany({
    where: { memberships: { some: {} } },
    select: {
      id: true,
      name: true,
      kind: true,
      disbandDate: true,
      parentAct: { select: { name: true } },
      memberships: {
        select: {
          leaveDate: true,
          idol: { select: { id: true, stageName: true, birthDate: true } },
        },
      },
    },
  });

  return acts.map((act) => {
    const disbanded = act.disbandDate !== null;
    // A member who left and rejoined has two memberships; they're one person
    // to pick, and current if either stint is still open.
    const members = new Map<string, BiasActMember>();
    for (const m of act.memberships) {
      const open = m.leaveDate === null && !disbanded;
      const existing = members.get(m.idol.id);
      if (existing) {
        existing.current ||= open;
      } else {
        members.set(m.idol.id, {
          idolId: m.idol.id,
          stageName: m.idol.stageName,
          birthDate: m.idol.birthDate,
          current: open,
        });
      }
    }
    return {
      id: act.id,
      name: act.name,
      kind: act.kind,
      disbanded,
      parentActName: act.parentAct?.name ?? null,
      members: [...members.values()].sort(compareSeniority),
    };
  });
}

export async function getBiasPicks(accountId: string): Promise<BiasPick[]> {
  return prisma.bias.findMany({ where: { accountId }, select: { actId: true, idolId: true } });
}

// Whether this exact idol-in-act is one of the account's biases. Only linked
// accounts ever have any, so an unlinked one is simply never a match.
export async function isBias(accountId: string, pick: BiasPick): Promise<boolean> {
  const bias = await prisma.bias.findUnique({
    where: { accountId_actId_idolId: { accountId, actId: pick.actId, idolId: pick.idolId } },
    select: { id: true },
  });
  return bias !== null;
}

export interface BiasListOptions {
  // Starts the first message, e.g. "Sean's biases: ". Already escaped.
  header: string;
  maxLength: number;
  // Applied to every group and idol name: Discord needs markdown escaped
  // ("IZ*ONE" would otherwise start italics), Twitch doesn't.
  escape?: (s: string) => string;
}

// The /biaslist messages for an account, or null when it has no biases.
export async function renderBiasList(accountId: string, options: BiasListOptions): Promise<string[] | null> {
  const [acts, picks] = await Promise.all([loadBiasActs(), getBiasPicks(accountId)]);
  const parts = buildBiasListParts(acts, picks, options.escape);
  if (isEmptyBiasList(parts)) return null;
  return formatBiasMessages(options.header, parts, options.maxLength);
}

export interface SharedBiasListOptions extends BiasListOptions {
  // Ends the last message, e.g. " :D". Room for it is kept in every message.
  footer: string;
}

export type SharedBiasListResult =
  | { status: "SELF_EMPTY" }
  | { status: "OTHER_EMPTY" }
  | { status: "NONE_SHARED" }
  | { status: "SHARED"; messages: string[] };

// The /sharedbiases messages for two accounts: the biases both picked, laid
// out like /biaslist. A null other account (unlinked, or never seen) has no
// biases. Each side counts as empty the way /biaslist decides it, so picks
// the idol import has since corrected away don't count.
export async function renderSharedBiasList(
  accountId: string,
  otherAccountId: string | null,
  options: SharedBiasListOptions,
): Promise<SharedBiasListResult> {
  const [acts, picks, otherPicks] = await Promise.all([
    loadBiasActs(),
    getBiasPicks(accountId),
    otherAccountId ? getBiasPicks(otherAccountId) : Promise.resolve([]),
  ]);

  if (isEmptyBiasList(buildBiasListParts(acts, picks))) return { status: "SELF_EMPTY" };
  if (isEmptyBiasList(buildBiasListParts(acts, otherPicks))) return { status: "OTHER_EMPTY" };

  const parts = buildBiasListParts(acts, sharedBiasPicks(picks, otherPicks), options.escape);
  if (isEmptyBiasList(parts)) return { status: "NONE_SHARED" };

  const messages = formatBiasMessages(options.header, parts, options.maxLength - options.footer.length);
  messages[messages.length - 1] += options.footer;
  return { status: "SHARED", messages };
}

// Applies a diff rather than replacing the whole list, so two editors open at
// once only ever undo each other's changes to the same idol.
export async function saveBiasChanges(
  accountId: string,
  add: readonly BiasPick[],
  remove: readonly BiasPick[],
): Promise<void> {
  if (add.length === 0 && remove.length === 0) return;
  await prisma.$transaction(async (tx) => {
    if (remove.length > 0) {
      await tx.bias.deleteMany({
        where: { accountId, OR: remove.map((p) => ({ actId: p.actId, idolId: p.idolId })) },
      });
    }
    if (add.length > 0) {
      await tx.bias.createMany({
        data: add.map((p) => ({ accountId, actId: p.actId, idolId: p.idolId })),
        skipDuplicates: true,
      });
    }
  });
}

// Biases belong to linked accounts only: an account holding both a Discord
// and a Twitch identity.
export async function isAccountLinked(accountId: string): Promise<boolean> {
  const platforms = await prisma.user.findMany({
    where: { accountId },
    select: { platform: true },
    distinct: ["platform"],
  });
  return platforms.length >= 2;
}

// The linked account behind a platform identity, or null when the bot has
// never seen them or they haven't linked — either way they have no biases.
export async function findLinkedAccountId(platform: Platform, externalId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { platform_externalId: { platform, externalId } },
    select: { accountId: true },
  });
  if (!user) return null;
  return (await isAccountLinked(user.accountId)) ? user.accountId : null;
}
