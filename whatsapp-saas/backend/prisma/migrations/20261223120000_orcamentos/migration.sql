-- CreateTable
CREATE TABLE "public"."CrmOrcamentoConfig" (
    "organizationId" TEXT NOT NULL,
    "empresaNome" TEXT,
    "documento" TEXT,
    "telefone" TEXT,
    "email" TEXT,
    "endereco" TEXT,
    "logo" TEXT,
    "cor" TEXT NOT NULL DEFAULT '#1d4836',
    "validadeDias" INTEGER NOT NULL DEFAULT 7,
    "pagamentoPadrao" TEXT,
    "observacaoPadrao" TEXT,
    "ultimoNumero" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmOrcamentoConfig_pkey" PRIMARY KEY ("organizationId")
);

-- CreateTable
CREATE TABLE "public"."CrmOrcamento" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "criadoPorId" TEXT NOT NULL,
    "vendedorNome" TEXT,
    "contactId" TEXT,
    "clienteNome" TEXT NOT NULL,
    "clienteTelefone" TEXT,
    "clienteDocumento" TEXT,
    "clienteEndereco" TEXT,
    "itens" JSONB NOT NULL,
    "descontoTipo" TEXT NOT NULL DEFAULT 'valor',
    "descontoEntrada" INTEGER NOT NULL DEFAULT 0,
    "subtotal" INTEGER NOT NULL,
    "desconto" INTEGER NOT NULL DEFAULT 0,
    "frete" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "pagamento" TEXT,
    "prazoEntrega" TEXT,
    "observacao" TEXT,
    "status" TEXT NOT NULL DEFAULT 'rascunho',
    "emitidoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validoAte" TIMESTAMP(3) NOT NULL,
    "enviadoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmOrcamento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CrmOrcamento_userId_createdAt_idx" ON "public"."CrmOrcamento"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "CrmOrcamento_contactId_idx" ON "public"."CrmOrcamento"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmOrcamento_organizationId_numero_key" ON "public"."CrmOrcamento"("organizationId", "numero");

-- AddForeignKey
ALTER TABLE "public"."CrmOrcamento" ADD CONSTRAINT "CrmOrcamento_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "public"."CrmContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

