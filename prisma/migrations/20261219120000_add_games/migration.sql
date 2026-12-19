-- CreateEnum
CREATE TYPE "GameKind" AS ENUM ('THIS_OR_THAT_IDOL');

-- CreateEnum
CREATE TYPE "GameStatus" AS ENUM ('RUNNING', 'FINISHED', 'STOPPED', 'ABORTED');

-- CreateEnum
CREATE TYPE "RoundOutcome" AS ENUM ('WIN', 'TIEBREAK', 'TIE');

-- CreateTable
CREATE TABLE "Game" (
    "id" TEXT NOT NULL,
    "kind" "GameKind" NOT NULL,
    "venue" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "status" "GameStatus" NOT NULL DEFAULT 'RUNNING',
    "startedByLogin" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "Game_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GameRound" (
    "id" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" "RoundOutcome" NOT NULL,
    "data" JSONB,

    CONSTRAINT "GameRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GameRoundIdol" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "idolId" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "mediaId" TEXT,
    "votes" INTEGER NOT NULL DEFAULT 0,
    "isWinner" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "GameRoundIdol_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GameVote" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "choice" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GameVote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Game_status_idx" ON "Game"("status");

-- CreateIndex
CREATE INDEX "Game_kind_startedAt_idx" ON "Game"("kind", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "GameRound_gameId_number_key" ON "GameRound"("gameId", "number");

-- CreateIndex
CREATE INDEX "GameRoundIdol_idolId_actId_idx" ON "GameRoundIdol"("idolId", "actId");

-- CreateIndex
CREATE UNIQUE INDEX "GameRoundIdol_roundId_slot_key" ON "GameRoundIdol"("roundId", "slot");

-- CreateIndex
CREATE INDEX "GameVote_userId_idx" ON "GameVote"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "GameVote_roundId_userId_key" ON "GameVote"("roundId", "userId");

-- AddForeignKey
ALTER TABLE "GameRound" ADD CONSTRAINT "GameRound_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameRoundIdol" ADD CONSTRAINT "GameRoundIdol_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "GameRound"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameRoundIdol" ADD CONSTRAINT "GameRoundIdol_idolId_fkey" FOREIGN KEY ("idolId") REFERENCES "Idol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameRoundIdol" ADD CONSTRAINT "GameRoundIdol_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameRoundIdol" ADD CONSTRAINT "GameRoundIdol_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "IdolMedia"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameVote" ADD CONSTRAINT "GameVote_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "GameRound"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GameVote" ADD CONSTRAINT "GameVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

