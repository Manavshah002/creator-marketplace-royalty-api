import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import type { Role } from "../generated/prisma/client.js";
import { env } from "../config/env.js";
import { HttpError } from "../utils/http-error.js";

interface AccessTokenPayload extends jwt.JwtPayload {
  sub: string;
  role: Role;
}

export const authenticate: RequestHandler = (req, _res, next) => {
  const authorization = req.header("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    next(new HttpError(401, "Authentication required", "UNAUTHENTICATED"));
    return;
  }

  try {
    const payload = jwt.verify(authorization.slice(7), env.JWT_ACCESS_SECRET);
    if (
      typeof payload === "string" ||
      typeof payload.sub !== "string" ||
      !["CREATOR", "BUYER", "ADMIN"].includes(String(payload.role))
    ) {
      throw new HttpError(401, "Invalid access token", "INVALID_TOKEN");
    }
    req.user = { id: payload.sub, role: payload.role as Role };
    next();
  } catch (error) {
    next(error instanceof HttpError ? error : new HttpError(401, "Invalid or expired access token", "INVALID_TOKEN"));
  }
};

export function requireRoles(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      next(new HttpError(401, "Authentication required", "UNAUTHENTICATED"));
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(new HttpError(403, "Insufficient permissions", "FORBIDDEN"));
      return;
    }
    next();
  };
}
