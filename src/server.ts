import { app } from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { prisma } from "./config/prisma.js";
import { redis } from "./config/redis.js";
import { mediaQueue, webhookDeadLetterQueue, webhookQueue } from "./queues/index.js";

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "Creator marketplace API listening");
});

server.on("error", (error) => {
  logger.fatal({ err: error }, "API server failed to start");
  process.exitCode = 1;
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "Stopping API server");
  server.close(async (error) => {
    if (error) {
      logger.error({ err: error }, "Error while closing API server");
      process.exitCode = 1;
    }
    try {
      await Promise.all([
        prisma.$disconnect(),
        redis.quit(),
        mediaQueue.close(),
        webhookQueue.close(),
        webhookDeadLetterQueue.close(),
      ]);
    } catch (shutdownError) {
      logger.error({ err: shutdownError }, "Error while releasing API resources");
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
