CREATE TYPE "Role" AS ENUM ('CREATOR', 'BUYER', 'ADMIN');
CREATE TYPE "AssetStatus" AS ENUM ('DRAFT', 'PROCESSING', 'PUBLISHED', 'FAILED');
CREATE TYPE "LedgerSide" AS ENUM ('DEBIT', 'CREDIT');

CREATE TABLE "User" (
  "id" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "role" "Role" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "RefreshToken" (
  "id" UUID NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "userId" UUID NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Wallet" (
  "id" UUID NOT NULL,
  "userId" UUID,
  "balance" BIGINT NOT NULL DEFAULT 0,
  "isPlatform" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Wallet_balance_nonnegative" CHECK ("balance" >= 0)
);
CREATE TABLE "Asset" (
  "id" UUID NOT NULL,
  "creatorId" UUID NOT NULL,
  "ownerId" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "priceCents" BIGINT NOT NULL,
  "royaltyBps" INTEGER NOT NULL DEFAULT 0,
  "status" "AssetStatus" NOT NULL DEFAULT 'DRAFT',
  "s3Key" TEXT NOT NULL,
  "previewKey" TEXT,
  "mimeType" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Asset_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Asset_priceCents_nonnegative" CHECK ("priceCents" > 0),
  CONSTRAINT "Asset_royaltyBps_range" CHECK ("royaltyBps" BETWEEN 0 AND 1000)
);
CREATE TABLE "Order" (
  "id" UUID NOT NULL,
  "assetId" UUID NOT NULL,
  "buyerId" UUID NOT NULL,
  "sellerId" UUID NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "platformFeeCents" BIGINT NOT NULL,
  "royaltyCents" BIGINT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Order_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Order_amountCents_positive" CHECK ("amountCents" > 0)
);
CREATE TABLE "LedgerEntry" (
  "id" UUID NOT NULL,
  "orderId" UUID NOT NULL,
  "walletId" UUID NOT NULL,
  "side" "LedgerSide" NOT NULL,
  "amountCents" BIGINT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LedgerEntry_amountCents_positive" CHECK ("amountCents" > 0)
);

CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");
CREATE INDEX "RefreshToken_userId_expiresAt_idx" ON "RefreshToken"("userId", "expiresAt");
CREATE UNIQUE INDEX "Wallet_userId_key" ON "Wallet"("userId");
CREATE UNIQUE INDEX "Wallet_single_platform_key" ON "Wallet"("isPlatform") WHERE "isPlatform" = true;
CREATE INDEX "Wallet_isPlatform_idx" ON "Wallet"("isPlatform");
CREATE UNIQUE INDEX "Asset_s3Key_key" ON "Asset"("s3Key");
CREATE UNIQUE INDEX "Asset_previewKey_key" ON "Asset"("previewKey");
CREATE INDEX "Asset_status_createdAt_idx" ON "Asset"("status", "createdAt");
CREATE INDEX "Asset_creatorId_idx" ON "Asset"("creatorId");
CREATE INDEX "Asset_ownerId_idx" ON "Asset"("ownerId");
CREATE UNIQUE INDEX "Order_idempotencyKey_key" ON "Order"("idempotencyKey");
CREATE INDEX "Order_assetId_createdAt_idx" ON "Order"("assetId", "createdAt");
CREATE INDEX "Order_buyerId_createdAt_idx" ON "Order"("buyerId", "createdAt");
CREATE INDEX "LedgerEntry_orderId_idx" ON "LedgerEntry"("orderId");
CREATE INDEX "LedgerEntry_walletId_createdAt_idx" ON "LedgerEntry"("walletId", "createdAt");

ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "Wallet" ("id", "userId", "balance", "isPlatform")
VALUES ('00000000-0000-4000-8000-000000000001', NULL, 0, true);
