-- Scanner: marcações retroativas (qualificado | orcamento | venda)

CREATE TABLE IF NOT EXISTS "scanner_marcacoes" (
    "id" TEXT NOT NULL,
    "admin" TEXT NOT NULL,
    "adminUserId" TEXT,
    "contaId" TEXT NOT NULL,
    "contatoId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "valor" DECIMAL(12,2),
    "eventTime" TIMESTAMP(3) NOT NULL,
    "evidenciaMessageId" TEXT NOT NULL,
    "chaveIdem" TEXT,
    "objetos" JSONB,
    "metaEnviado" BOOLEAN NOT NULL DEFAULT false,
    "metaResposta" JSONB,
    "dryRun" BOOLEAN NOT NULL DEFAULT true,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "desfeitoEm" TIMESTAMP(3),
    CONSTRAINT "scanner_marcacoes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "scanner_marcacoes_chaveIdem_key" ON "scanner_marcacoes"("chaveIdem");
CREATE INDEX IF NOT EXISTS "scanner_marcacoes_contaId_criadoEm_idx" ON "scanner_marcacoes"("contaId", "criadoEm");
CREATE INDEX IF NOT EXISTS "scanner_marcacoes_contaId_tipo_criadoEm_idx" ON "scanner_marcacoes"("contaId", "tipo", "criadoEm");
CREATE INDEX IF NOT EXISTS "scanner_marcacoes_contatoId_idx" ON "scanner_marcacoes"("contatoId");
