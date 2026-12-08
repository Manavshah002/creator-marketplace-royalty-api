import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { logger } from "./config/logger.js";
import { assetsRouter } from "./modules/assets/assets.routes.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { ledgerRouter } from "./modules/ledger/ledger.routes.js";
import { webhooksRouter } from "./modules/webhooks/webhooks.routes.js";
import { errorHandler } from "./middleware/error-handler.js";
import { HttpError } from "./utils/http-error.js";

export const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(pinoHttp({ logger }));
app.use(express.json({ limit: "1mb", strict: true }));

app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});

app.use("/api/auth", authRouter);
app.use("/api/assets", assetsRouter);
app.use("/api/ledger", ledgerRouter);
app.use("/api/webhooks", webhooksRouter);

app.use((_req, _res, next) => {
  next(new HttpError(404, "Route not found", "NOT_FOUND"));
});
app.use(errorHandler);
