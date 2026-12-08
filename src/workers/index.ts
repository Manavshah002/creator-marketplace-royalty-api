import { Worker } from "bullmq";
import { logger } from "../config/logger.js";
import { redis } from "../config/redis.js";
import { webhookDeadLetterQueue } from "../queues/index.js";
import { createMediaWorker } from "./media.worker.js";

interface PaymentWebhookJob {
  eventType: "payment.succeeded" | "payment.failed";
  orderId: string;
  occurredAt: string;
}

const mediaWorker = createMediaWorker();
const webhookWorker = new Worker<PaymentWebhookJob>(
  "payment-webhooks",
  async (job) => {
    logger.info(
      { eventType: job.data.eventType, orderId: job.data.orderId },
      "Processed simulated payment webhook",
    );
  },
  { connection: redis, concurrency: 8 },
);

webhookWorker.on("failed", (job, error) => {
  if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) {
    return;
  }
  void webhookDeadLetterQueue
    .add(
      "failed-payment-event",
      { originalJobId: job.id, payload: job.data, failureReason: error.message },
      { jobId: `dead-${job.id}`, removeOnComplete: 1000 },
    )
    .catch((queueError: unknown) => {
      logger.error({ err: queueError, jobId: job.id }, "Failed to enqueue webhook dead-letter job");
    });
});

for (const worker of [mediaWorker, webhookWorker]) {
  worker.on("error", (error) => logger.error({ err: error }, "Queue worker error"));
}

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "Stopping queue workers");
  await Promise.all([mediaWorker.close(), webhookWorker.close()]);
  await Promise.all([webhookDeadLetterQueue.close(), redis.quit()]);
  process.exitCode = 0;
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
