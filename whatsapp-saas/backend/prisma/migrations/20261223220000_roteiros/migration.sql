-- Gerador de Roteiro: cada pedido e os roteiros que saíram dele. Só cria tabela nova.
CREATE TABLE IF NOT EXISTS "RoteiroGeracao" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "orgId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'rodando',
  "pedido" JSONB NOT NULL,
  "roteiros" JSONB,
  "erro" TEXT,
  "custoUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RoteiroGeracao_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RoteiroGeracao_userId_createdAt_idx" ON "RoteiroGeracao"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "RoteiroGeracao_orgId_createdAt_idx" ON "RoteiroGeracao"("orgId", "createdAt");
