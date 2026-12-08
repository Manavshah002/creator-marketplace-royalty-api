import { randomUUID } from "node:crypto";
import { AssetStatus } from "../../generated/prisma/client.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { Order } from "../../generated/prisma/client.js";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { logger } from "../../config/logger.js";
import { HttpError } from "../../utils/http-error.js";

const platformWalletId = "00000000-0000-4000-8000-000000000001";
const maximumAttempts = 12;

function isSerializationConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }
  if (error.code === "P2034") {
    return true;
  }
  if (error.code !== "P2010" || typeof error.meta !== "object" || error.meta === null) {
    return false;
  }

  const driverAdapterError = Reflect.get(error.meta, "driverAdapterError");
  if (typeof driverAdapterError !== "object" || driverAdapterError === null) {
    return false;
  }
  const cause = Reflect.get(driverAdapterError, "cause");
  if (typeof cause !== "object" || cause === null) {
    return false;
  }
  const originalCode = Reflect.get(cause, "originalCode");
  return originalCode === "40001" || originalCode === "40P01";
}

function calculateFee(amount: bigint, basisPoints: number): bigint {
  return (amount * BigInt(basisPoints)) / 10_000n;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function purchaseAsset(input: {
  buyerId: string;
  assetId: string;
  idempotencyKey: string;
}): Promise<{ order: Order; replayed: boolean }> {
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const previous = await tx.order.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
          });
          if (previous) {
            if (previous.buyerId !== input.buyerId || previous.assetId !== input.assetId) {
              throw new HttpError(409, "Idempotency key was already used for a different purchase", "IDEMPOTENCY_CONFLICT");
            }
            return { order: previous, replayed: true };
          }

          const lockedAssets = await tx.$queryRaw<
            Array<{
              id: string;
              ownerId: string;
              creatorId: string;
              priceCents: bigint;
              royaltyBps: number;
              status: string;
              isListed: boolean;
            }>
          >`
            SELECT "id", "ownerId", "creatorId", "priceCents", "royaltyBps", "status", "isListed"
            FROM "Asset"
            WHERE "id" = ${input.assetId}::uuid
            FOR UPDATE
          `;
          const asset = lockedAssets[0];
          if (!asset || asset.status !== AssetStatus.PUBLISHED || !asset.isListed) {
            throw new HttpError(404, "Published asset not found", "ASSET_NOT_FOUND");
          }
          if (asset.ownerId === input.buyerId) {
            throw new HttpError(409, "You already own this asset", "ALREADY_OWNER");
          }

          const buyerWallet = await tx.wallet.findUnique({ where: { userId: input.buyerId } });
          const sellerWallet = await tx.wallet.findUnique({ where: { userId: asset.ownerId } });
          const creatorWallet = await tx.wallet.findUnique({ where: { userId: asset.creatorId } });
          const platformWallet = await tx.wallet.findUnique({ where: { id: platformWalletId } });
          if (!buyerWallet || !sellerWallet || !creatorWallet || !platformWallet) {
            throw new HttpError(409, "Required marketplace wallet is unavailable", "WALLET_UNAVAILABLE");
          }

          const involvedWalletIds = [
            buyerWallet.id,
            sellerWallet.id,
            creatorWallet.id,
            platformWallet.id,
          ];
          for (const walletId of [...new Set(involvedWalletIds)].sort()) {
            await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "id" FROM "Wallet" WHERE "id" = ${walletId}::uuid FOR UPDATE
            `;
          }

          const lockedBuyer = await tx.wallet.findUnique({ where: { id: buyerWallet.id } });
          if (!lockedBuyer || lockedBuyer.balance < asset.priceCents) {
            throw new HttpError(409, "Insufficient wallet balance", "INSUFFICIENT_FUNDS");
          }

          const primarySale = asset.ownerId === asset.creatorId;
          const platformFeeBps = primarySale ? 1500 : env.PLATFORM_FEE_BPS;
          const platformFeeCents = calculateFee(asset.priceCents, platformFeeBps);
          const royaltyCents = primarySale
            ? 0n
            : calculateFee(asset.priceCents, asset.royaltyBps);
          const sellerProceeds = asset.priceCents - platformFeeCents - royaltyCents;
          if (sellerProceeds < 0n) {
            throw new HttpError(409, "Royalty and platform fees exceed the purchase price", "INVALID_PAYOUT_SPLIT");
          }

          const order = await tx.order.create({
            data: {
              assetId: input.assetId,
              buyerId: input.buyerId,
              sellerId: asset.ownerId,
              amountCents: asset.priceCents,
              platformFeeCents,
              royaltyCents,
              idempotencyKey: input.idempotencyKey,
            },
          });

          await tx.wallet.update({
            where: { id: buyerWallet.id },
            data: { balance: { decrement: asset.priceCents } },
          });

          const credits: Array<{ walletId: string; amountCents: bigint }> = primarySale
            ? [
                { walletId: sellerWallet.id, amountCents: sellerProceeds },
                { walletId: platformWallet.id, amountCents: platformFeeCents },
              ]
            : [
                { walletId: sellerWallet.id, amountCents: sellerProceeds },
                { walletId: creatorWallet.id, amountCents: royaltyCents },
                { walletId: platformWallet.id, amountCents: platformFeeCents },
              ];

          for (const credit of credits) {
            if (credit.amountCents > 0n) {
              await tx.wallet.update({
                where: { id: credit.walletId },
                data: { balance: { increment: credit.amountCents } },
              });
            }
          }

          const entries = [
            {
              id: randomUUID(),
              orderId: order.id,
              walletId: buyerWallet.id,
              side: "DEBIT" as const,
              amountCents: asset.priceCents,
            },
            ...credits
              .filter((credit) => credit.amountCents > 0n)
              .map((credit) => ({
                id: randomUUID(),
                orderId: order.id,
                walletId: credit.walletId,
                side: "CREDIT" as const,
                amountCents: credit.amountCents,
              })),
          ];
          if (
            entries
              .filter((entry) => entry.side === "CREDIT")
              .reduce((sum, entry) => sum + entry.amountCents, 0n) !== asset.priceCents
          ) {
            throw new Error("Ledger credit allocation does not balance the purchase debit");
          }

          await tx.ledgerEntry.createMany({ data: entries });
          await tx.asset.update({
            where: { id: input.assetId },
            data: { ownerId: input.buyerId, isListed: false },
          });
          return { order, replayed: false };
        },
        { isolationLevel: "Serializable", maxWait: 10_000, timeout: 15_000 },
      );
    } catch (error) {
      if (!isSerializationConflict(error)) {
        throw error;
      }
      if (attempt === maximumAttempts - 1) {
        logger.warn({ assetId: input.assetId, attempts: maximumAttempts }, "Purchase transaction serialization retry limit reached");
        throw new HttpError(409, "Asset purchase conflicted with another transaction; retry the request", "PURCHASE_CONFLICT");
      }
      await delay(10 + Math.floor(Math.random() * Math.min(250, 25 * (attempt + 1))));
    }
  }
  throw new HttpError(409, "Purchase could not be completed", "PURCHASE_CONFLICT");
}
