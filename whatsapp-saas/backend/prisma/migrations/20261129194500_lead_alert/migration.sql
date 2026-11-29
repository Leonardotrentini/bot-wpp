-- LeadAlert: alertas Qualificando → WhatsApp do Leo (VESTO OFICIAL)

CREATE TABLE IF NOT EXISTS "LeadAlert" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "debounceUntil" TIMESTAMP(3),
  "anchorAt" TIMESTAMP(3),
  "triggerMessageId" TEXT,
  "fingerprint" TEXT,
  "score" INTEGER,
  "classe" TEXT,
  "messageText" TEXT,
  "extraction" JSONB,
  "igSnapshot" JSONB,
  "payload" JSONB,
  "error" TEXT,
  "providerMessageId" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LeadAlert_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "LeadAlert_userId_status_debounceUntil_idx"
  ON "LeadAlert"("userId", "status", "debounceUntil");
CREATE INDEX IF NOT EXISTS "LeadAlert_userId_contactId_status_idx"
  ON "LeadAlert"("userId", "contactId", "status");
CREATE INDEX IF NOT EXISTS "LeadAlert_userId_createdAt_idx"
  ON "LeadAlert"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "LeadAlert_fingerprint_idx"
  ON "LeadAlert"("fingerprint");
