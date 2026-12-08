import { createHash } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { redis } from "../../config/redis.js";
import { webhookQueue } from "../../queues/index.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";

const webhookSchema = z.object({
  eventType: z.enum(["payment.succeeded", "payment.failed"]),
  orderId: z.string().uuid(),
  occurredAt: z.string().datetime(),
});

export const webhooksRouter = Router();

webhooksRouter.post(
  "/payment",
  rateLimit({ prefix: "rate:payment-webhook", limit: 120, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.header("Idempotency-Key")?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      throw new HttpError(400, "A unique Idempotency-Key of 8 to 128 characters is required", "IDEMPOTENCY_KEY_REQUIRED");
    }
    const payload = webhookSchema.parse(req.body);
    const keyHash = createHash("sha256").update(idempotencyKey).digest("hex");
    const payloadHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const redisKey = `webhook:idempotency:${keyHash}`;
    const inserted = await redis.set(redisKey, payloadHash, "PX", 86_400_000, "NX");
    if (inserted !== "OK") {
      const existingHash = await redis.get(redisKey);
      if (existingHash !== payloadHash) {
        throw new HttpError(409, "Idempotency-Key was already used for a different webhook", "IDEMPOTENCY_CONFLICT");
      }
      res.status(202).json({ accepted: true, duplicate: true });
      return;
    }

    try {
      await webhookQueue.add("payment-event", payload, {
        jobId: keyHash,
        attempts: 5,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: 1000,
      });
    } catch (error) {
      await redis.del(redisKey);
      throw error;
    }
    res.status(202).json({ accepted: true, duplicate: false });
  }),
);
