import { randomUUID } from "node:crypto";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AssetStatus, Role } from "../../generated/prisma/client.js";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { redis } from "../../config/redis.js";
import { s3 } from "../../config/s3.js";
import { mediaQueue } from "../../queues/index.js";
import { authenticate, requireRoles } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";

const createAssetSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(5000).default(""),
  priceCents: z.string().regex(/^[1-9]\d{0,17}$/).transform(BigInt),
  royaltyBps: z.number().int().min(0).max(1000).default(0),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
});

const listSchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const assetIdSchema = z.string().uuid();
const listingSchema = z.object({
  priceCents: z.string().regex(/^[1-9]\d{0,17}$/).transform(BigInt),
});

export const assetsRouter = Router();

assetsRouter.post(
  "/",
  authenticate,
  requireRoles(Role.CREATOR),
  rateLimit({ prefix: "rate:asset-create", limit: 30, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const input = createAssetSchema.parse(req.body);
    const extension = input.mimeType === "image/jpeg" ? "jpg" : input.mimeType.split("/")[1];
    const s3Key = `assets/${req.user!.id}/${randomUUID()}.${extension}`;
    const asset = await prisma.asset.create({
      data: {
        creatorId: req.user!.id,
        ownerId: req.user!.id,
        title: input.title,
        description: input.description,
        priceCents: input.priceCents,
        royaltyBps: input.royaltyBps,
        mimeType: input.mimeType,
        s3Key,
      },
      select: { id: true, title: true, status: true },
    });
    const uploadUrl = await getSignedUrl(
      s3,
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: s3Key,
        ContentType: input.mimeType,
      }),
      { expiresIn: 300 },
    );
    res.status(201).json({ asset, uploadUrl, uploadExpiresInSeconds: 300 });
  }),
);

assetsRouter.post(
  "/:id/uploaded",
  authenticate,
  requireRoles(Role.CREATOR),
  rateLimit({ prefix: "rate:asset-uploaded", limit: 30, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const assetId = assetIdSchema.parse(req.params.id);
    const updated = await prisma.asset.updateMany({
      where: {
        id: assetId,
        creatorId: req.user!.id,
        status: AssetStatus.DRAFT,
      },
      data: { status: AssetStatus.PROCESSING },
    });
    if (updated.count !== 1) {
      throw new HttpError(404, "Draft asset not found", "ASSET_NOT_FOUND");
    }

    try {
      await mediaQueue.add(
        "process-image",
        { assetId },
        { attempts: 5, backoff: { type: "exponential", delay: 1000 }, removeOnComplete: 1000 },
      );
    } catch (error) {
      await prisma.asset.updateMany({
        where: { id: assetId, creatorId: req.user!.id, status: AssetStatus.PROCESSING },
        data: { status: AssetStatus.DRAFT },
      });
      throw error;
    }
    res.status(202).json({ assetId, status: AssetStatus.PROCESSING });
  }),
);

assetsRouter.post(
  "/:id/listing",
  authenticate,
  requireRoles(Role.CREATOR, Role.BUYER),
  rateLimit({ prefix: "rate:asset-listing", limit: 30, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const assetId = assetIdSchema.parse(req.params.id);
    const { priceCents } = listingSchema.parse(req.body);
    const updated = await prisma.asset.updateMany({
      where: {
        id: assetId,
        ownerId: req.user!.id,
        status: AssetStatus.PUBLISHED,
      },
      data: { priceCents, isListed: true },
    });
    if (updated.count !== 1) {
      throw new HttpError(404, "Published asset owned by the current user not found", "ASSET_NOT_FOUND");
    }
    res.status(200).json({ assetId, isListed: true, priceCents: priceCents.toString() });
  }),
);

assetsRouter.get(
  "/",
  rateLimit({ prefix: "rate:asset-list", limit: 120, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const { cursor, limit } = listSchema.parse(req.query);
    const cacheKey = `storefront:${cursor ?? "first"}:${limit}`;
    const cached = await redis.get(cacheKey);
    if (cached) {
      res.json(JSON.parse(cached) as unknown);
      return;
    }

    const rows = await prisma.asset.findMany({
      where: { status: AssetStatus.PUBLISHED, isListed: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        title: true,
        description: true,
        priceCents: true,
        royaltyBps: true,
        previewKey: true,
        creator: { select: { id: true } },
        createdAt: true,
      },
    });
    const hasMore = rows.length > limit;
    const assets = rows.slice(0, limit).map((asset) => ({
      ...asset,
      priceCents: asset.priceCents.toString(),
      previewUrl: asset.previewKey
        ? `${env.S3_PUBLIC_BASE_URL ?? `https://${env.S3_BUCKET}.s3.${env.S3_REGION}.amazonaws.com`}/${asset.previewKey}`
        : null,
      previewKey: undefined,
    }));
    const result = {
      assets,
      nextCursor: hasMore ? assets.at(-1)?.id ?? null : null,
    };
    await redis.set(cacheKey, JSON.stringify(result), "EX", 30);
    res.json(result);
  }),
);

assetsRouter.get(
  "/:id/download",
  authenticate,
  rateLimit({ prefix: "rate:asset-download", limit: 60, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const assetId = assetIdSchema.parse(req.params.id);
    const asset = await prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset || asset.status !== AssetStatus.PUBLISHED) {
      throw new HttpError(404, "Asset not found", "ASSET_NOT_FOUND");
    }
    if (asset.ownerId !== req.user!.id) {
      throw new HttpError(403, "Only the current asset owner can download the original", "NOT_ASSET_OWNER");
    }

    const downloadUrl = await getSignedUrl(
      s3,
      new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: asset.s3Key }),
      { expiresIn: 60 },
    );
    res.json({ downloadUrl, expiresInSeconds: 60 });
  }),
);
