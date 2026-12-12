import "dotenv/config";
import { createServer } from "http";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { connectDB } from "./config/database.js";
import { env } from "./config/env.js";
import routes from "./routes/index.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";
import { initSocket } from "./socket.js";
import { startReminderScheduler } from "./services/reminderScheduler.js";
import { startSplitScheduler } from "./services/splitScheduler.js";
import { startBackupScheduler } from "./services/backupService.js";
import { startFinanceHandoverWorker } from "./services/financeHandoverWorker.js";
import { startCallSyncWorker } from "./services/callSyncService.js";
import { startIdleAlertScheduler } from "./services/idleAlertScheduler.js";
import { startLeadPaymentDecisionScheduler } from "./services/leadPaymentDecisions.js";
import { startInactiveLeadScheduler } from "./services/inactiveLeadScheduler.js";
import { startWhatsApp } from "./services/whatsapp/service.js";
import { startWhatsAppFollowups } from "./services/whatsapp/followups.js";

import { activityLog } from "./middleware/activityLog.js";
const app = express();

// ─── Security & Parsing Middleware ────────────────────────────────────────────
app.use(helmet());
app.use(
  cors({
    origin: [env.CLIENT_URL, "http://localhost:3001", "http://localhost:19006","https://draw-crm.deltainstitutions.com"],
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

if (env.NODE_ENV === "development") {
  app.use(morgan("dev"));
}

// ─── API Routes ───────────────────────────────────────────────────────────────
// Every save, delete, upload, export and recording opened, written once it is answered (2026-12-12).
app.use(activityLog);
app.use("/api/v1", routes);

// ─── 404 & Error Handlers ─────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Start Server ─────────────────────────────────────────────────────────────
const start = async () => {
  await connectDB();
  const httpServer = createServer(app);
  initSocket(httpServer);
  httpServer.listen(env.PORT, () => {
    console.log(`🚀 Server running on http://localhost:${env.PORT} [${env.NODE_ENV}]`);
    console.log(`📋 API Base: http://localhost:${env.PORT}/api/v1`);
    console.log(`client side runing on ${env.CLIENT_URL}`)
    // Start after server is listening so Socket.IO is ready for emitToUser
    startReminderScheduler();
    startSplitScheduler();
    startBackupScheduler();
    startFinanceHandoverWorker();
    // 3CX calls with leads, every minute (off without THREECX_* or with RUN_SCHEDULERS=false).
    startCallSyncWorker();
    // Idle alerts, every minute (off until switched on in Settings; not with RUN_SCHEDULERS=false).
    startIdleAlertScheduler();
    // Finance's decision on each balance payment sent from a lead — only an approved one counts (2026-10-26).
    startLeadPaymentDecisionScheduler();
    // Leads nobody acted on in time, every minute (does nothing until switched on in Settings; not with RUN_SCHEDULERS=false).
    startInactiveLeadScheduler();
    // Each person's linked WhatsApp, back after a restart (off with WHATSAPP=off or RUN_SCHEDULERS=false). One process only.
    startWhatsApp();
    // Automatic WhatsApp follow-ups to leads who went quiet, every minute — nothing until a Super Admin switches them on.
    startWhatsAppFollowups();
  });
};

start();

export default app;
