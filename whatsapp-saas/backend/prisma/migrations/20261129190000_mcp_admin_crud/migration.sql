-- MCP admin CRUD (VESTO OFICIAL): auditoria, soft-delete de fluxo, métricas A/B, campos personalizados, ligações

ALTER TABLE "CrmFlow" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "CrmFlow_userId_deletedAt_idx" ON "CrmFlow"("userId", "deletedAt");

ALTER TABLE "CrmContactReminder" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'reminder';
ALTER TABLE "CrmContactReminder" ADD COLUMN IF NOT EXISTS "durationMinutes" INTEGER;

CREATE TABLE IF NOT EXISTS "AdminChangeLog" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT 'claude-mcp',
    "entidade" TEXT NOT NULL,
    "entidadeId" TEXT,
    "acao" TEXT,
    "antes" JSONB,
    "depois" JSONB,
    "undoneAt" TIMESTAMP(3),
    "undoOfId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AdminChangeLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "AdminChangeLog_orgId_createdAt_idx" ON "AdminChangeLog"("orgId", "createdAt");
CREATE INDEX IF NOT EXISTS "AdminChangeLog_orgId_entidade_createdAt_idx" ON "AdminChangeLog"("orgId", "entidade", "createdAt");
CREATE INDEX IF NOT EXISTS "AdminChangeLog_entidadeId_idx" ON "AdminChangeLog"("entidadeId");

CREATE TABLE IF NOT EXISTS "CrmFlowSendMetric" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "contactId" TEXT,
    "variantIndex" INTEGER NOT NULL DEFAULT 0,
    "actionIndex" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmFlowSendMetric_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CrmFlowSendMetric_flowId_sentAt_idx" ON "CrmFlowSendMetric"("flowId", "sentAt");
CREATE INDEX IF NOT EXISTS "CrmFlowSendMetric_userId_sentAt_idx" ON "CrmFlowSendMetric"("userId", "sentAt");
CREATE INDEX IF NOT EXISTS "CrmFlowSendMetric_flowId_variantIndex_sentAt_idx" ON "CrmFlowSendMetric"("flowId", "variantIndex", "sentAt");

CREATE TABLE IF NOT EXISTS "CrmCustomFieldDef" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'text',
    "options" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmCustomFieldDef_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CrmCustomFieldDef_userId_key_key" ON "CrmCustomFieldDef"("userId", "key");
CREATE INDEX IF NOT EXISTS "CrmCustomFieldDef_userId_idx" ON "CrmCustomFieldDef"("userId");
CREATE INDEX IF NOT EXISTS "CrmCustomFieldDef_orgId_idx" ON "CrmCustomFieldDef"("orgId");
