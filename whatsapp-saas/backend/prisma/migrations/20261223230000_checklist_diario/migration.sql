-- Checklist diário por vendedor e pontos. Só acrescenta tabelas e colunas.
-- AlterTable
ALTER TABLE "CrmGamificacaoConfig" ADD COLUMN IF NOT EXISTS "pontos" JSONB;

-- AlterTable
ALTER TABLE "CrmGamificacaoPref" ADD COLUMN IF NOT EXISTS "checklist" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmChecklistDia" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dia" TEXT NOT NULL,
    "geradoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sobraram" INTEGER NOT NULL DEFAULT 0,
    "bonus" INTEGER NOT NULL DEFAULT 0,
    "bonusEm" TIMESTAMP(3),

    CONSTRAINT "CrmChecklistDia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmChecklistItem" (
    "id" TEXT NOT NULL,
    "diaId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "regra" TEXT NOT NULL,
    "prioridade" INTEGER NOT NULL,
    "ordem" INTEGER NOT NULL,
    "contactId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "detalhe" TEXT NOT NULL,
    "pontos" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'aberto',
    "origem" TEXT,
    "pontosGanhos" INTEGER NOT NULL DEFAULT 0,
    "fechadoEm" TIMESTAMP(3),

    CONSTRAINT "CrmChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CrmChecklistDia_dia_idx" ON "CrmChecklistDia"("dia");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmChecklistDia_userId_dia_key" ON "CrmChecklistDia"("userId", "dia");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CrmChecklistItem_userId_fechadoEm_idx" ON "CrmChecklistItem"("userId", "fechadoEm");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmChecklistItem_diaId_conversationId_key" ON "CrmChecklistItem"("diaId", "conversationId");

-- AddForeignKey
ALTER TABLE "CrmChecklistItem" ADD CONSTRAINT "CrmChecklistItem_diaId_fkey" FOREIGN KEY ("diaId") REFERENCES "CrmChecklistDia"("id") ON DELETE CASCADE ON UPDATE CASCADE;

