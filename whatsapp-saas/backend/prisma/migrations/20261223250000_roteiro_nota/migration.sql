-- Estrelas que a loja dá a cada roteiro ou mensagem. Só cria tabela nova.
CREATE TABLE IF NOT EXISTS "RoteiroNota" (
  "id" TEXT NOT NULL,
  "geracaoId" TEXT NOT NULL,
  "tipo" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "orgId" TEXT,
  "formato" TEXT NOT NULL DEFAULT 'video',
  "nichos" TEXT[],
  "estrelas" INTEGER NOT NULL,
  "motivos" TEXT[],
  "comentario" TEXT NOT NULL DEFAULT '',
  "texto" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RoteiroNota_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RoteiroNota_geracaoId_tipo_key" ON "RoteiroNota"("geracaoId", "tipo");
CREATE INDEX IF NOT EXISTS "RoteiroNota_orgId_formato_updatedAt_idx" ON "RoteiroNota"("orgId", "formato", "updatedAt");
CREATE INDEX IF NOT EXISTS "RoteiroNota_userId_formato_updatedAt_idx" ON "RoteiroNota"("userId", "formato", "updatedAt");
