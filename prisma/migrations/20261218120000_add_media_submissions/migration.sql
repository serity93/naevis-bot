-- CreateEnum
CREATE TYPE "SubmissionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SubmissionSource" AS ENUM ('COMMAND', 'MESSAGE');

-- CreateTable
CREATE TABLE "MediaSubmission" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actId" TEXT,
    "idolId" TEXT,
    "requestedActName" TEXT,
    "requestedIdolName" TEXT,
    "batchId" TEXT NOT NULL,
    "source" "SubmissionSource" NOT NULL,
    "messageUrl" TEXT,
    "fileName" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "status" "SubmissionStatus" NOT NULL DEFAULT 'PENDING',
    "rejectReason" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "mediaId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MediaSubmission_mediaId_key" ON "MediaSubmission"("mediaId");

-- CreateIndex
CREATE INDEX "MediaSubmission_status_createdAt_idx" ON "MediaSubmission"("status", "createdAt");

-- CreateIndex
CREATE INDEX "MediaSubmission_userId_status_idx" ON "MediaSubmission"("userId", "status");

-- CreateIndex
CREATE INDEX "MediaSubmission_batchId_idx" ON "MediaSubmission"("batchId");

-- CreateIndex
CREATE INDEX "MediaSubmission_sha256_idx" ON "MediaSubmission"("sha256");

-- AddForeignKey
ALTER TABLE "MediaSubmission" ADD CONSTRAINT "MediaSubmission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaSubmission" ADD CONSTRAINT "MediaSubmission_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaSubmission" ADD CONSTRAINT "MediaSubmission_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaSubmission" ADD CONSTRAINT "MediaSubmission_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "IdolMedia"("id") ON DELETE SET NULL ON UPDATE CASCADE;
