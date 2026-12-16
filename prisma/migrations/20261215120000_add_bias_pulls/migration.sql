-- CreateEnum
CREATE TYPE "PullSource" AS ENUM ('REDEEM', 'TEST');

-- CreateTable
CREATE TABLE "IdolMedia" (
    "id" TEXT NOT NULL,
    "idolId" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdolMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdolPull" (
    "id" TEXT NOT NULL,
    "idolId" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "mediaId" TEXT,
    "userId" TEXT,
    "source" "PullSource" NOT NULL,
    "redemptionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdolPull_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "IdolMedia_path_key" ON "IdolMedia"("path");

-- CreateIndex
CREATE INDEX "IdolMedia_idolId_actId_idx" ON "IdolMedia"("idolId", "actId");

-- CreateIndex
CREATE UNIQUE INDEX "IdolPull_redemptionId_key" ON "IdolPull"("redemptionId");

-- CreateIndex
CREATE INDEX "IdolPull_userId_idx" ON "IdolPull"("userId");

-- CreateIndex
CREATE INDEX "IdolPull_idolId_actId_idx" ON "IdolPull"("idolId", "actId");

-- AddForeignKey
ALTER TABLE "IdolMedia" ADD CONSTRAINT "IdolMedia_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolMedia" ADD CONSTRAINT "IdolMedia_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolPull" ADD CONSTRAINT "IdolPull_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolPull" ADD CONSTRAINT "IdolPull_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolPull" ADD CONSTRAINT "IdolPull_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "IdolMedia"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdolPull" ADD CONSTRAINT "IdolPull_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

