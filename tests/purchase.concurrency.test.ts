import { randomUUID } from "node:crypto";
import request from "supertest";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AssetStatus, Role } from "../src/generated/prisma/client.js";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/config/prisma.js";
import { redis } from "../src/config/redis.js";

describe("concurrent asset purchases", () => {
  const creatorId = randomUUID();
  const buyerIds = Array.from({ length: 20 }, () => randomUUID());
  const assetId = randomUUID();
  const runId = randomUUID();
  let buyerToken = "";

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: creatorId,
        email: `creator-${runId}@example.test`,
        passwordHash: await bcrypt.hash("concurrency-test-password", 4),
        role: Role.CREATOR,
        wallet: { create: { balance: 0n } },
      },
    });
    await prisma.user.createMany({
      data: buyerIds.map((id, index) => ({
        id,
        email: `buyer-${index}-${runId}@example.test`,
        passwordHash: "test",
        role: Role.BUYER,
      })),
    });
    await prisma.wallet.createMany({
      data: buyerIds.map((userId) => ({ userId, balance: 100_000n })),
    });
    await prisma.asset.create({
      data: {
        id: assetId,
        creatorId,
        ownerId: creatorId,
        title: "Concurrency test asset",
        description: "",
        priceCents: 5000n,
        royaltyBps: 500,
        status: AssetStatus.PUBLISHED,
        isListed: true,
        s3Key: `tests/${runId}/original.png`,
        previewKey: `tests/${runId}/preview.webp`,
        mimeType: "image/png",
      },
    });
    buyerToken = jwt.sign({ role: Role.BUYER }, env.JWT_ACCESS_SECRET, {
      subject: buyerIds[0],
      expiresIn: 900,
    });
  });

  afterAll(async () => {
    await prisma.ledgerEntry.deleteMany({ where: { order: { assetId } } });
    await prisma.order.deleteMany({ where: { assetId } });
    await prisma.asset.deleteMany({ where: { id: assetId } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: [creatorId, ...buyerIds] } } });
    await prisma.wallet.deleteMany({ where: { userId: { in: [creatorId, ...buyerIds] } } });
    await prisma.user.deleteMany({ where: { id: { in: [creatorId, ...buyerIds] } } });
    await prisma.$disconnect();
    await redis.quit();
  });

  it("allows exactly one of 20 simultaneous buyers to acquire an asset", async () => {
    const responses = await Promise.all(
      buyerIds.map((buyerId, index) =>
        request(app)
          .post("/api/ledger/purchases")
          .set(
            "Authorization",
            `Bearer ${index === 0 ? buyerToken : jwt.sign({ role: Role.BUYER }, env.JWT_ACCESS_SECRET, { subject: buyerId, expiresIn: 900 })}`,
          )
          .set("Idempotency-Key", `concurrency-${runId}-${index}`)
          .send({ assetId }),
      ),
    );

    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    expect(responses.filter((response) => response.status >= 200 && response.status < 300)).toHaveLength(1);

    const ledger = await prisma.ledgerEntry.findMany({ where: { order: { assetId } } });
    const orders = await prisma.order.findMany({ where: { assetId } });
    const purchasedAsset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    expect(orders).toHaveLength(1);
    expect(purchasedAsset.isListed).toBe(false);
    const debitTotal = ledger
      .filter((entry) => entry.side === "DEBIT")
      .reduce((sum, entry) => sum + entry.amountCents, 0n);
    const creditTotal = ledger
      .filter((entry) => entry.side === "CREDIT")
      .reduce((sum, entry) => sum + entry.amountCents, 0n);
    expect(debitTotal).toBe(5000n);
    expect(creditTotal).toBe(5000n);
  });
});
