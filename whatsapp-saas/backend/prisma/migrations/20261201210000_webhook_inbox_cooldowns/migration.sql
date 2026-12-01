-- Cooldowns de restart/backfill na WhatsAppConnection (sobrevivem a deploy)
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "lastSoftRestartAt" TIMESTAMP(3);
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "lastBackfillAt" TIMESTAMP(3);
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "lastChatActivityBackfillAt" TIMESTAMP(3);

-- Inbox persistente de webhooks Evolution
CREATE TABLE IF NOT EXISTS "WebhookInbox" (
    "id" TEXT NOT NULL,
    "instanceName" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "jobKind" TEXT NOT NULL DEFAULT 'full',
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "messageKey" TEXT,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookInbox_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "WebhookInbox_status_priority_nextAttemptAt_idx"
  ON "WebhookInbox"("status", "priority", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "WebhookInbox_status_receivedAt_idx"
  ON "WebhookInbox"("status", "receivedAt");
CREATE INDEX IF NOT EXISTS "WebhookInbox_instanceName_receivedAt_idx"
  ON "WebhookInbox"("instanceName", "receivedAt");
CREATE INDEX IF NOT EXISTS "WebhookInbox_messageKey_idx"
  ON "WebhookInbox"("messageKey");
CREATE INDEX IF NOT EXISTS "WebhookInbox_status_processedAt_idx"
  ON "WebhookInbox"("status", "processedAt");
