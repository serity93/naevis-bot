-- CreateEnum
CREATE TYPE "Rarity" AS ENUM ('COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY');

-- AlterTable
ALTER TABLE "IdolMedia" ADD COLUMN "rarity" "Rarity" NOT NULL DEFAULT 'COMMON';

-- AlterTable
-- Every pull so far was made before rarities existed, so all were common. The
-- default only backfills them: new pulls must say which tier they rolled.
ALTER TABLE "IdolPull" ADD COLUMN "rarity" "Rarity" NOT NULL DEFAULT 'COMMON';
ALTER TABLE "IdolPull" ALTER COLUMN "rarity" DROP DEFAULT;

-- CreateIndex
CREATE INDEX "IdolMedia_enabled_rarity_idx" ON "IdolMedia"("enabled", "rarity");
