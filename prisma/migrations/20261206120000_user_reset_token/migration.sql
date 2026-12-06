-- AlterTable User: separate password-reset tokens from admin invite tokens
ALTER TABLE "User" ADD COLUMN "resetTokenHash" TEXT,
ADD COLUMN "resetExpiresAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "User_resetTokenHash_key" ON "User"("resetTokenHash");
