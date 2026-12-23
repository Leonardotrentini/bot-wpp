-- Metas mensais, metas por vendedor e gamificação. Só cria tabelas novas.
-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmMeta" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "mes" TEXT NOT NULL,
    "faturamento" INTEGER NOT NULL,
    "ticketNovo" INTEGER NOT NULL,
    "ticketRecorrente" INTEGER,
    "pctRecorrente" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "cpaNovo" INTEGER NOT NULL,
    "taxaQualificacao" DOUBLE PRECISION NOT NULL,
    "taxaOrcamento" DOUBLE PRECISION,
    "taxaFechamento" DOUBLE PRECISION NOT NULL,
    "investimentoDisponivel" INTEGER,
    "investimentoManual" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmMeta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmMetaVendedor" (
    "id" TEXT NOT NULL,
    "metaId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "faturamento" INTEGER NOT NULL,
    "participa" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "CrmMetaVendedor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmGamificacaoConfig" (
    "organizationId" TEXT NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT false,
    "corrida" BOOLEAN NOT NULL DEFAULT true,
    "avisarDono" BOOLEAN NOT NULL DEFAULT true,
    "frasesIncentivo" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "frasesCorrida" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmGamificacaoConfig_pkey" PRIMARY KEY ("organizationId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmGamificacaoPref" (
    "userId" TEXT NOT NULL,
    "venda" BOOLEAN NOT NULL DEFAULT true,
    "incentivo" BOOLEAN NOT NULL DEFAULT true,
    "corrida" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmGamificacaoPref_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmGamificacaoEnvio" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "dia" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmGamificacaoEnvio_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmMeta_organizationId_mes_key" ON "CrmMeta"("organizationId", "mes");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CrmMetaVendedor_userId_idx" ON "CrmMetaVendedor"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmMetaVendedor_metaId_userId_key" ON "CrmMetaVendedor"("metaId", "userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CrmGamificacaoEnvio_userId_tipo_dia_idx" ON "CrmGamificacaoEnvio"("userId", "tipo", "dia");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmGamificacaoEnvio_userId_chave_key" ON "CrmGamificacaoEnvio"("userId", "chave");

-- AddForeignKey
ALTER TABLE "CrmMetaVendedor" ADD CONSTRAINT "CrmMetaVendedor_metaId_fkey" FOREIGN KEY ("metaId") REFERENCES "CrmMeta"("id") ON DELETE CASCADE ON UPDATE CASCADE;
