-- MCP Scanner: opt-in por conta, log de auditoria e autoria de mensagem.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "scannerEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "scannerEnabledAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "ScannerAccessLog" (
    "id" TEXT NOT NULL,
    "actorEmail" TEXT NOT NULL,
    "actorUserId" TEXT,
    "tool" TEXT NOT NULL,
    "accountId" TEXT,
    "paramsJson" JSONB,
    "resultCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScannerAccessLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ScannerAccessLog_actorEmail_createdAt_idx" ON "ScannerAccessLog"("actorEmail", "createdAt");
CREATE INDEX IF NOT EXISTS "ScannerAccessLog_accountId_createdAt_idx" ON "ScannerAccessLog"("accountId", "createdAt");
CREATE INDEX IF NOT EXISTS "ScannerAccessLog_createdAt_idx" ON "ScannerAccessLog"("createdAt");

DO $$ BEGIN
  ALTER TABLE "ScannerAccessLog"
    ADD CONSTRAINT "ScannerAccessLog_actorUserId_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "CrmMessage" ADD COLUMN IF NOT EXISTS "sentBySource" TEXT;
ALTER TABLE "CrmMessage" ADD COLUMN IF NOT EXISTS "sentByUserId" TEXT;
ALTER TABLE "CrmMessage" ADD COLUMN IF NOT EXISTS "flowId" TEXT;

CREATE INDEX IF NOT EXISTS "CrmMessage_userId_timestamp_idx" ON "CrmMessage"("userId", "timestamp");
CREATE INDEX IF NOT EXISTS "CrmMessage_conversationId_createdAt_idx" ON "CrmMessage"("conversationId", "createdAt");
CREATE INDEX IF NOT EXISTS "CrmMessage_sentByUserId_idx" ON "CrmMessage"("sentByUserId");
CREATE INDEX IF NOT EXISTS "CrmMessage_flowId_idx" ON "CrmMessage"("flowId");
