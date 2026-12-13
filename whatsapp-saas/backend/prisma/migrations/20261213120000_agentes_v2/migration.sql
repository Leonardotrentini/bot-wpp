-- Agentes IA v2 (construtor por empresa): só adiciona colunas com padrão e tabelas novas. Nenhuma tabela do SDR é alterada.
-- AlterTable
ALTER TABLE "public"."CrmAiAgent" ADD COLUMN     "draftConfig" JSONB,
ADD COLUMN     "draftUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "draftUpdatedBy" TEXT,
ADD COLUMN     "engine" TEXT NOT NULL DEFAULT 'legacy',
ADD COLUMN     "publishedVersion" INTEGER,
ADD COLUMN     "scopeUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'desligado',
ADD COLUMN     "statusChangedAt" TIMESTAMP(3),
ADD COLUMN     "statusChangedBy" TEXT,
ADD COLUMN     "templateKey" TEXT;

-- CreateTable
CREATE TABLE "public"."CrmAiAgentConfigVersion" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "config" JSONB NOT NULL,
    "note" TEXT,
    "authorId" TEXT,
    "authorName" TEXT,
    "restoredFrom" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAiAgentConfigVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."OrganizationAgentKeys" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "anthropicKeyEnc" TEXT,
    "anthropicLast4" TEXT,
    "anthropicStatus" TEXT,
    "anthropicCheckedAt" TIMESTAMP(3),
    "openaiKeyEnc" TEXT,
    "openaiLast4" TEXT,
    "openaiStatus" TEXT,
    "openaiCheckedAt" TIMESTAMP(3),
    "monthlyBudgetUsd" DOUBLE PRECISION,
    "budgetAction" TEXT NOT NULL DEFAULT 'pausar',
    "budgetAlert80Month" TEXT,
    "budgetAlert100Month" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "OrganizationAgentKeys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CrmAiAgentConvState" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "contactId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "modeOverride" TEXT,
    "pausedUntil" TIMESTAMP(3),
    "pauseReason" TEXT,
    "stageKey" TEXT,
    "stageEnteredAt" TIMESTAMP(3),
    "humanSince" TIMESTAMP(3),
    "humanReason" TEXT,
    "lastAlertAt" TIMESTAMP(3),
    "slaDueAt" TIMESTAMP(3),
    "slaAlerts" INTEGER NOT NULL DEFAULT 0,
    "abVariant" TEXT,
    "abConverted" BOOLEAN NOT NULL DEFAULT false,
    "openingSentAt" TIMESTAMP(3),
    "firstReplyAt" TIMESTAMP(3),
    "counters" JSONB,
    "ficha" JSONB,
    "marcos" JSONB,
    "fuTouches" INTEGER NOT NULL DEFAULT 0,
    "lastInboundAt" TIMESTAMP(3),
    "lastAgentSendAt" TIMESTAMP(3),
    "answeredUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmAiAgentConvState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CrmAiAgentEvent" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT,
    "conversationId" TEXT,
    "contactId" TEXT,
    "type" TEXT NOT NULL,
    "payload" JSONB,
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAiAgentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CrmAiAgentDraftReply" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "contactId" TEXT,
    "text" TEXT NOT NULL,
    "balloons" JSONB,
    "actions" JSONB,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "editedText" TEXT,
    "blockReason" TEXT,
    "model" TEXT,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedBy" TEXT,

    CONSTRAINT "CrmAiAgentDraftReply_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CrmAiAgentTemplate" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "niche" TEXT,
    "description" TEXT,
    "config" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "CrmAiAgentTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CrmAiAgentAudit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT,
    "agentId" TEXT,
    "actor" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'painel',
    "action" TEXT NOT NULL,
    "detail" JSONB,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmAiAgentAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmAiAgentConfigVersion_organizationId_idx" ON "public"."CrmAiAgentConfigVersion"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAiAgentConfigVersion_agentId_version_key" ON "public"."CrmAiAgentConfigVersion"("agentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "OrganizationAgentKeys_organizationId_key" ON "public"."OrganizationAgentKeys"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAiAgentConvState_conversationId_key" ON "public"."CrmAiAgentConvState"("conversationId");

-- CreateIndex
CREATE INDEX "CrmAiAgentConvState_agentId_idx" ON "public"."CrmAiAgentConvState"("agentId");

-- CreateIndex
CREATE INDEX "CrmAiAgentConvState_organizationId_idx" ON "public"."CrmAiAgentConvState"("organizationId");

-- CreateIndex
CREATE INDEX "CrmAiAgentConvState_slaDueAt_idx" ON "public"."CrmAiAgentConvState"("slaDueAt");

-- CreateIndex
CREATE INDEX "CrmAiAgentEvent_agentId_createdAt_idx" ON "public"."CrmAiAgentEvent"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmAiAgentEvent_organizationId_createdAt_idx" ON "public"."CrmAiAgentEvent"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmAiAgentEvent_conversationId_createdAt_idx" ON "public"."CrmAiAgentEvent"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmAiAgentDraftReply_conversationId_status_idx" ON "public"."CrmAiAgentDraftReply"("conversationId", "status");

-- CreateIndex
CREATE INDEX "CrmAiAgentDraftReply_agentId_createdAt_idx" ON "public"."CrmAiAgentDraftReply"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmAiAgentDraftReply_userId_status_idx" ON "public"."CrmAiAgentDraftReply"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CrmAiAgentTemplate_key_key" ON "public"."CrmAiAgentTemplate"("key");

-- CreateIndex
CREATE INDEX "CrmAiAgentAudit_organizationId_createdAt_idx" ON "public"."CrmAiAgentAudit"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmAiAgentAudit_agentId_createdAt_idx" ON "public"."CrmAiAgentAudit"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "CrmAiAgent_engine_status_idx" ON "public"."CrmAiAgent"("engine", "status");

-- AddForeignKey
ALTER TABLE "public"."CrmAiAgentConfigVersion" ADD CONSTRAINT "CrmAiAgentConfigVersion_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "public"."CrmAiAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

