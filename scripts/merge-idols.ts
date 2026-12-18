// Updates an idol data file in place with whatever the database has that the
// file doesn't, such as idols, acts and members added through the admin
// portal. Nothing already in the file is changed, notes included; where the
// file and the database disagree, the file is kept and the difference listed.
// See src/core/idols/mergeData.ts.
//
//   npm run idols:merge -- data/idols.json --dry-run   # show what would be added
//   npm run idols:merge -- data/idols.json
//
// Run it before editing the file and importing it, so the import can't remove
// a member that was only ever added in the portal.

import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { exportIdolData } from "../src/core/idols/exportData.js";
import { describeIssues, importFileSchema } from "../src/core/idols/importData.js";
import { mergeIntoFile } from "../src/core/idols/mergeData.js";
import { prisma } from "../src/db/client.js";

// Formatted like the rest of the repo when Prettier is installed (it's a dev
// dependency), which keeps short lists on one line as the data files have
// them, so the diff shows only what was added.
async function format(json: string, path: string): Promise<string> {
  try {
    const prettier = await import("prettier");
    const options = (await prettier.resolveConfig(path)) ?? {};
    return await prettier.format(json, { ...options, filepath: path });
  } catch {
    console.warn("Prettier isn't available, so every list is written out one item per line.");
    return json;
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const paths = args.filter((a) => a !== "--dry-run");
  if (paths.length !== 1 || paths[0]!.startsWith("--")) {
    console.error("Usage: npm run idols:merge -- <file.json> [--dry-run]");
    return 2;
  }
  const path = paths[0]!;

  let text: string;
  let raw: unknown;
  try {
    text = await readFile(path, "utf8");
    raw = JSON.parse(text);
  } catch (err) {
    console.error(`Couldn't read ${path}: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  // Merging into a file the import would refuse would only hide its problems.
  const parsed = importFileSchema.safeParse(raw);
  if (!parsed.success) {
    console.error(`${path} has problems, fix them first. Nothing was changed:`);
    for (const line of describeIssues(parsed.error)) console.error(`  - ${line}`);
    return 1;
  }

  const result = mergeIntoFile(raw as Record<string, unknown>, await exportIdolData(prisma));
  const { added } = result;
  const total = added.companies.length + added.idols.length + added.acts.length + added.members.length;

  const list = (label: string, items: string[]) => {
    if (items.length > 0) console.log(`  ${label.padEnd(10)} ${items.length}: ${items.join(", ")}`);
  };
  console.log(
    total === 0
      ? `${path} already has everything stored.`
      : dryRun
        ? `Dry run, nothing was written. Would add to ${path}:`
        : `Added to ${path}:`,
  );
  list("companies", added.companies);
  list("idols", added.idols);
  list("acts", added.acts);
  list("members", added.members);

  const { notImported } = result;
  if (notImported.companies + notImported.idols + notImported.acts > 0) {
    console.log(
      `In the file but not stored yet (not imported?): ${notImported.companies} companies, ` +
        `${notImported.idols} idols, ${notImported.acts} acts.`,
    );
  }
  if (result.differences.length > 0) {
    console.log(`\nKept as the file has them, though the database differs (${result.differences.length}):`);
    for (const d of result.differences) console.log(`  - ${d}`);
  }

  if (total === 0 || dryRun) return 0;

  // The result must still be a file the import accepts.
  const check = importFileSchema.safeParse(result.file);
  if (!check.success) {
    console.error("The merged file wouldn't import, so it wasn't written:");
    for (const line of describeIssues(check.error)) console.error(`  - ${line}`);
    return 1;
  }
  let out = await format(`${JSON.stringify(result.file, null, 2)}\n`, path);
  if (text.includes("\r\n")) out = out.replace(/\r?\n/g, "\r\n");
  await writeFile(path, out, "utf8");
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
