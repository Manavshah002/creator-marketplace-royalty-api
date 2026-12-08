import { Queue } from "bullmq";
import { redis } from "../config/redis.js";

export const mediaQueue = new Queue("media-processing", { connection: redis });
export const webhookQueue = new Queue("payment-webhooks", { connection: redis });
export const webhookDeadLetterQueue = new Queue("payment-webhooks-dead-letter", { connection: redis });
