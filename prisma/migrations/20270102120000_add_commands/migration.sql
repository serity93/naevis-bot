-- CreateEnum
CREATE TYPE "CommandLevel" AS ENUM ('EVERYONE', 'FOLLOWER', 'SUBSCRIBER', 'VIP', 'MODERATOR', 'STREAMER');

-- CreateTable
CREATE TABLE "DisabledCommand" (
    "platform" "Platform" NOT NULL,
    "name" TEXT NOT NULL,
    "disabledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DisabledCommand_pkey" PRIMARY KEY ("platform","name")
);

-- CreateTable
CREATE TABLE "CustomCommand" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "response" TEXT NOT NULL,
    "level" "CommandLevel" NOT NULL DEFAULT 'EVERYONE',
    "userCooldownSeconds" INTEGER NOT NULL,
    "globalCooldownSeconds" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomCommand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomCommandName" (
    "name" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "CustomCommandName_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomCommandName_commandId_position_key" ON "CustomCommandName"("commandId", "position");

-- AddForeignKey
ALTER TABLE "CustomCommandName" ADD CONSTRAINT "CustomCommandName_commandId_fkey" FOREIGN KEY ("commandId") REFERENCES "CustomCommand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

