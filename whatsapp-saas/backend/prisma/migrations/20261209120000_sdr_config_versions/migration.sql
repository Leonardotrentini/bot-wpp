-- SDR Vesto v2: versões da configuração editável no painel (só cria tabela nova; não altera nenhuma existente)
CREATE TABLE IF NOT EXISTS "CrmAiSdrConfigVersion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "overrides" JSONB NOT NULL,
    "changes" JSONB,
    "note" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT,
    "restoredFrom" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmAiSdrConfigVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CrmAiSdrConfigVersion_userId_version_key" ON "CrmAiSdrConfigVersion"("userId", "version");
CREATE INDEX IF NOT EXISTS "CrmAiSdrConfigVersion_userId_createdAt_idx" ON "CrmAiSdrConfigVersion"("userId", "createdAt");
