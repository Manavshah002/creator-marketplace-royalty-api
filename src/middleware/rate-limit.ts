import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { redis } from "../config/redis.js";
import { HttpError } from "../utils/http-error.js";

const slidingWindowScript = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
redis.call('ZADD', key, now, member)
local count = redis.call('ZCARD', key)
redis.call('PEXPIRE', key, windowMs)
return {count, count <= limit and 1 or 0}
`;

export function rateLimit(options: { limit: number; windowMs: number; prefix: string }): RequestHandler {
  return async (req, _res, next) => {
    try {
      const identity = req.user?.id ?? req.ip ?? "unknown";
      const now = Date.now();
      const result = (await redis.eval(
        slidingWindowScript,
        1,
        `${options.prefix}:${identity}`,
        now,
        options.windowMs,
        options.limit,
        `${now}:${randomUUID()}`,
      )) as [number, number];

      if (result[1] !== 1) {
        next(new HttpError(429, "Too many requests", "RATE_LIMITED"));
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
