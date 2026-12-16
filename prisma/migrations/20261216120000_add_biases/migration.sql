-- CreateTable
CREATE TABLE "Bias" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "idolId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Bias_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Bias_actId_idx" ON "Bias"("actId");

-- CreateIndex
CREATE INDEX "Bias_idolId_idx" ON "Bias"("idolId");

-- CreateIndex
CREATE UNIQUE INDEX "Bias_accountId_actId_idolId_key" ON "Bias"("accountId", "actId", "idolId");

-- AddForeignKey
ALTER TABLE "Bias" ADD CONSTRAINT "Bias_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bias" ADD CONSTRAINT "Bias_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bias" ADD CONSTRAINT "Bias_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

