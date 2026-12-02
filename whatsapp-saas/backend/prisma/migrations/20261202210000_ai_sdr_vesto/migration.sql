-- Agente SDR Vesto
CREATE TABLE IF NOT EXISTS "CrmAiSdrState" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "pausedUntil" TIMESTAMP(3),
    "calendarEventId" TEXT,
    "meetLink" TEXT,
    "lastEscalateReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmAiSdrState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CrmAiSdrState_conversationId_key" ON "CrmAiSdrState"("conversationId");
CREATE INDEX IF NOT EXISTS "CrmAiSdrState_userId_idx" ON "CrmAiSdrState"("userId");
CREATE INDEX IF NOT EXISTS "CrmAiSdrState_pausedUntil_idx" ON "CrmAiSdrState"("pausedUntil");

CREATE TABLE IF NOT EXISTS "CrmAiSdrDraft" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "contactId" TEXT,
    "originalText" TEXT NOT NULL,
    "editedText" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "model" TEXT,
    "costUsd" DOUBLE PRECISION,
    "meta" JSONB,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmAiSdrDraft_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CrmAiSdrDraft_userId_status_createdAt_idx" ON "CrmAiSdrDraft"("userId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "CrmAiSdrDraft_conversationId_status_idx" ON "CrmAiSdrDraft"("conversationId", "status");

CREATE TABLE IF NOT EXISTS "CrmAiSdrEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "contactId" TEXT,
    "type" TEXT NOT NULL,
    "payload" JSONB,
    "costUsd" DOUBLE PRECISION,
    "model" TEXT,
    "variantKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmAiSdrEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CrmAiSdrEvent_userId_type_createdAt_idx" ON "CrmAiSdrEvent"("userId", "type", "createdAt");
CREATE INDEX IF NOT EXISTS "CrmAiSdrEvent_conversationId_createdAt_idx" ON "CrmAiSdrEvent"("conversationId", "createdAt");

CREATE TABLE IF NOT EXISTS "CrmAiSdrEdit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "draftId" TEXT,
    "originalText" TEXT NOT NULL,
    "editedText" TEXT NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'edit',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmAiSdrEdit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CrmAiSdrEdit_userId_createdAt_idx" ON "CrmAiSdrEdit"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "CrmAiSdrEdit_conversationId_idx" ON "CrmAiSdrEdit"("conversationId");

CREATE TABLE IF NOT EXISTS "CrmAiSdrSlotHold" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'provisional',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmAiSdrSlotHold_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CrmAiSdrSlotHold_expiresAt_startAt_idx" ON "CrmAiSdrSlotHold"("expiresAt", "startAt");
CREATE INDEX IF NOT EXISTS "CrmAiSdrSlotHold_conversationId_idx" ON "CrmAiSdrSlotHold"("conversationId");

CREATE TABLE IF NOT EXISTS "CrmAiSdrAbStat" (
    "id" TEXT NOT NULL,
    "situationKey" TEXT NOT NULL,
    "variant" TEXT NOT NULL,
    "text" TEXT,
    "shown" INTEGER NOT NULL DEFAULT 0,
    "conversions" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmAiSdrAbStat_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CrmAiSdrAbStat_situationKey_variant_key" ON "CrmAiSdrAbStat"("situationKey", "variant");

CREATE TABLE IF NOT EXISTS "CrmAiSdrKbVersion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmAiSdrKbVersion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CrmAiSdrKbVersion_userId_createdAt_idx" ON "CrmAiSdrKbVersion"("userId", "createdAt");
