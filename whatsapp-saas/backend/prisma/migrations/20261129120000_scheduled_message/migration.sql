-- Mensagens agendadas pelo Claude (MCP)
CREATE TABLE IF NOT EXISTS "ScheduledMessage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "sendAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdBy" TEXT NOT NULL DEFAULT 'claude',
    "batchId" TEXT,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScheduledMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ScheduledMessage_status_sendAt_idx" ON "ScheduledMessage"("status", "sendAt");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_userId_status_idx" ON "ScheduledMessage"("userId", "status");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_batchId_idx" ON "ScheduledMessage"("batchId");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_conversationId_idx" ON "ScheduledMessage"("conversationId");
CREATE INDEX IF NOT EXISTS "ScheduledMessage_userId_sentAt_idx" ON "ScheduledMessage"("userId", "sentAt");
