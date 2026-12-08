import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { Worker, type Job } from "bullmq";
import sharp from "sharp";
import { AssetStatus } from "../generated/prisma/client.js";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { redis } from "../config/redis.js";
import { s3 } from "../config/s3.js";

interface MediaJob {
  assetId: string;
}

async function processMediaJob(job: Job<MediaJob>): Promise<void> {
  const asset = await prisma.asset.findUnique({ where: { id: job.data.assetId } });
  if (!asset || asset.status === AssetStatus.PUBLISHED) {
    return;
  }

  await prisma.asset.update({
    where: { id: asset.id },
    data: { status: AssetStatus.PROCESSING },
  });

  try {
    const source = await s3.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: asset.s3Key }));
    if (!source.Body) {
      throw new Error("Uploaded asset has an empty S3 object body");
    }

    const original = Buffer.from(await source.Body.transformToByteArray());
    const preview = await sharp(original, { limitInputPixels: 100_000_000 })
      .resize(48, 48, { fit: "inside" })
      .resize(512, 512, { fit: "contain", kernel: sharp.kernel.nearest, background: "#ffffff" })
      .blur(2)
      .webp({ quality: 72 })
      .toBuffer();
    const previewKey = `previews/${asset.id}.webp`;

    await s3.send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: previewKey,
        Body: preview,
        ContentType: "image/webp",
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );
    await prisma.asset.update({
      where: { id: asset.id },
      data: { previewKey, status: AssetStatus.PUBLISHED, isListed: true },
    });
  } catch (error) {
    await prisma.asset.update({
      where: { id: asset.id },
      data: { status: AssetStatus.FAILED },
    });
    throw error;
  }
}

export function createMediaWorker(): Worker<MediaJob> {
  return new Worker<MediaJob>("media-processing", processMediaJob, {
    connection: redis,
    concurrency: 4,
  });
}
