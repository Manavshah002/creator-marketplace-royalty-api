import { Role } from "../../generated/prisma/client.js";
import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRoles } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import { purchaseAsset } from "./purchase.service.js";

const purchaseSchema = z.object({
  assetId: z.string().uuid(),
});

export const ledgerRouter = Router();

ledgerRouter.post(
  "/purchases",
  authenticate,
  requireRoles(Role.BUYER),
  rateLimit({ prefix: "rate:purchase", limit: 60, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const idempotencyKey = req.header("Idempotency-Key")?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      throw new HttpError(400, "A unique Idempotency-Key of 8 to 128 characters is required", "IDEMPOTENCY_KEY_REQUIRED");
    }
    const { assetId } = purchaseSchema.parse(req.body);
    const result = await purchaseAsset({
      buyerId: req.user!.id,
      assetId,
      idempotencyKey,
    });
    res.status(result.replayed ? 200 : 201).json({
      order: {
        ...result.order,
        amountCents: result.order.amountCents.toString(),
        platformFeeCents: result.order.platformFeeCents.toString(),
        royaltyCents: result.order.royaltyCents.toString(),
      },
      replayed: result.replayed,
    });
  }),
);
