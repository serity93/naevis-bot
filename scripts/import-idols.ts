// Loads idols, acts (groups, sub-units, solo careers) and companies from a
// JSON file into the database. See src/core/idols/importData.ts for how
// re-imports behave, and data/idols.example.json for the file format.
//
//   npm run idols:import -- data/idols.json --dry-run   # show what would change
//   npm run idols:import -- data/idols.json

import "dotenv/config";
import { readFile } from "node:fs/promises";
import {
  describeIssues,
  ImportError,
  importFileSchema,
  importIdolData,
} from "../src/core/idols/importData.js";
import { prisma } from "../src/db/client.js";

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const paths = args.filter((a) => a !== "--dry-run");
  if (paths.length !== 1 || paths[0]!.startsWith("--")) {
    console.error("Usage: npm run idols:import -- <file.json> [--dry-run]");
    return 2;
  }
  const path = paths[0]!;

  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    console.error(`Couldn't read ${path}: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  const parsed = importFileSchema.safeParse(raw);
  if (!parsed.success) {
    console.error(`${path} has problems — nothing was imported:`);
    for (const line of describeIssues(parsed.error)) console.error(`  - ${line}`);
    return 1;
  }

  try {
    const s = await importIdolData(prisma, parsed.data, { dryRun });
    console.log(dryRun ? "Dry run — nothing was written. This import would:" : "Imported:");
    console.log(`  companies    ${s.companies.created} created, ${s.companies.updated} updated`);
    console.log(`  idols        ${s.idols.created} created, ${s.idols.updated} updated`);
    console.log(`  acts         ${s.acts.created} created, ${s.acts.updated} updated`);
    console.log(
      `  memberships  ${s.memberships.created} created, ${s.memberships.updated} updated, ${s.memberships.removed} removed`,
    );
    for (const w of s.warnings) console.warn(`Warning: ${w}`);
    return 0;
  } catch (err) {
    if (err instanceof ImportError) {
      console.error(`${path} has problems — nothing was imported:`);
      for (const p of err.problems) console.error(`  - ${p}`);
      return 1;
    }
    throw err;
  }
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
