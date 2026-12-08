import { createHmac, randomBytes } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";

const registerSchema = z.object({
  email: z.string().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(12).max(128),
  role: z.enum(["CREATOR", "BUYER"]),
});

const credentialsSchema = z.object({
  email: z.string().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(128),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(32).max(512),
});

function refreshTokenHash(token: string): string {
  return createHmac("sha256", env.JWT_REFRESH_SECRET).update(token).digest("hex");
}

async function createTokenPair(user: { id: string; role: "CREATOR" | "BUYER" | "ADMIN" }) {
  const accessToken = jwt.sign({ role: user.role }, env.JWT_ACCESS_SECRET, {
    subject: user.id,
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
  });
  const refreshToken = randomBytes(48).toString("base64url");
  await prisma.refreshToken.create({
    data: {
      tokenHash: refreshTokenHash(refreshToken),
      userId: user.id,
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000),
    },
  });
  return { accessToken, refreshToken };
}

export const authRouter = Router();

authRouter.post(
  "/register",
  rateLimit({ prefix: "rate:auth-register", limit: 10, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const input = registerSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(input.password, 12);
    const user = await prisma.user.create({
      data: {
        email: input.email,
        passwordHash,
        role: input.role,
        wallet: { create: {} },
      },
      select: { id: true, email: true, role: true },
    });
    const tokens = await createTokenPair(user);
    res.status(201).json({ user, ...tokens });
  }),
);

authRouter.post(
  "/login",
  rateLimit({ prefix: "rate:auth-login", limit: 10, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const input = credentialsSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: input.email } });
    const passwordMatches = user ? await bcrypt.compare(input.password, user.passwordHash) : false;
    if (!user || !passwordMatches) {
      throw new HttpError(401, "Invalid email or password", "INVALID_CREDENTIALS");
    }

    const tokens = await createTokenPair(user);
    res.json({
      user: { id: user.id, email: user.email, role: user.role },
      ...tokens,
    });
  }),
);

authRouter.post(
  "/refresh",
  rateLimit({ prefix: "rate:auth-refresh", limit: 20, windowMs: 60_000 }),
  asyncHandler(async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    const tokenHash = refreshTokenHash(refreshToken);
    const rotated = await prisma.$transaction(async (tx) => {
      const current = await tx.refreshToken.findUnique({
        where: { tokenHash },
        include: { user: { select: { id: true, role: true } } },
      });
      if (!current || current.revokedAt || current.expiresAt <= new Date()) {
        throw new HttpError(401, "Invalid or expired refresh token", "INVALID_REFRESH_TOKEN");
      }

      const revoked = await tx.refreshToken.updateMany({
        where: { id: current.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (revoked.count !== 1) {
        throw new HttpError(401, "Refresh token has already been used", "REFRESH_TOKEN_REUSED");
      }

      const replacement = randomBytes(48).toString("base64url");
      await tx.refreshToken.create({
        data: {
          tokenHash: refreshTokenHash(replacement),
          userId: current.user.id,
          expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000),
        },
      });
      return { user: current.user, refreshToken: replacement };
    });

    const accessToken = jwt.sign({ role: rotated.user.role }, env.JWT_ACCESS_SECRET, {
      subject: rotated.user.id,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
    });
    res.json({ accessToken, refreshToken: rotated.refreshToken });
  }),
);
