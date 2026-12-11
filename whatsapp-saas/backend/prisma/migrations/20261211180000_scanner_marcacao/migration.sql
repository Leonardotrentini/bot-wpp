-- Marcador do MCP scanner: registro das marcações (qualificado/orçamento/venda) feitas em contas de clientes.
-- Só cria tabela nova; não altera nenhuma existente.
CREATE TABLE IF NOT EXISTS "ScannerMarcacao" (
    "id" TEXT NOT NULL,
    "actorEmail" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "conversationId" TEXT,
    "tipo" TEXT NOT NULL,
    "valor" DOUBLE PRECISION,
    "eventTime" TIMESTAMP(3) NOT NULL,
    "evidenciaMessageId" TEXT,
    "objetos" JSONB,
    "metaSolicitado" BOOLEAN NOT NULL DEFAULT false,
    "metaEnviado" BOOLEAN NOT NULL DEFAULT false,
    "metaResposta" JSONB,
    "parentId" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "desfeitoEm" TIMESTAMP(3),
    CONSTRAINT "ScannerMarcacao_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ScannerMarcacao_accountId_criadoEm_idx" ON "ScannerMarcacao"("accountId", "criadoEm");
CREATE INDEX IF NOT EXISTS "ScannerMarcacao_accountId_tipo_evidenciaMessageId_idx" ON "ScannerMarcacao"("accountId", "tipo", "evidenciaMessageId");
CREATE INDEX IF NOT EXISTS "ScannerMarcacao_contactId_idx" ON "ScannerMarcacao"("contactId");
CREATE INDEX IF NOT EXISTS "ScannerMarcacao_parentId_idx" ON "ScannerMarcacao"("parentId");
