-- AlterTable
ALTER TABLE "public"."CrmConversation" ADD COLUMN     "disparoEm" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "public"."CrmDisparo" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "criadoPorId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'agendado',
    "travaUserId" TEXT,
    "motivoPausa" TEXT,
    "publico" JSONB NOT NULL,
    "mensagens" JSONB NOT NULL,
    "ritmo" JSONB NOT NULL,
    "midiaTipo" TEXT,
    "agendadoPara" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "proximoEnvioEm" TIMESTAMP(3),
    "enviadosNoBloco" INTEGER NOT NULL DEFAULT 0,
    "falhasSeguidas" INTEGER NOT NULL DEFAULT 0,
    "iniciadoEm" TIMESTAMP(3),
    "retomadoEm" TIMESTAMP(3),
    "concluidoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDisparo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CrmDisparoMidia" (
    "disparoId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "dados" BYTEA NOT NULL,

    CONSTRAINT "CrmDisparoMidia_pkey" PRIMARY KEY ("disparoId")
);

-- CreateTable
CREATE TABLE "public"."CrmDisparoDestino" (
    "id" TEXT NOT NULL,
    "disparoId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "contactId" TEXT,
    "conversationId" TEXT,
    "chave" TEXT NOT NULL,
    "nome" TEXT,
    "telefone" TEXT,
    "ordem" INTEGER NOT NULL,
    "variante" INTEGER NOT NULL,
    "corpo" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pendente',
    "motivo" TEXT,
    "providerMessageId" TEXT,
    "enviadoEm" TIMESTAMP(3),
    "respondidoEm" TIMESTAMP(3),
    "saiuEm" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDisparoDestino_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CrmDisparoDescadastro" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "lidJid" TEXT,
    "nome" TEXT,
    "origem" TEXT NOT NULL DEFAULT 'resposta',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmDisparoDescadastro_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmDisparo_travaUserId_key" ON "public"."CrmDisparo"("travaUserId");

-- CreateIndex
CREATE INDEX "CrmDisparo_status_proximoEnvioEm_idx" ON "public"."CrmDisparo"("status", "proximoEnvioEm");

-- CreateIndex
CREATE INDEX "CrmDisparo_userId_createdAt_idx" ON "public"."CrmDisparo"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "CrmDisparoDestino_disparoId_status_ordem_idx" ON "public"."CrmDisparoDestino"("disparoId", "status", "ordem");

-- CreateIndex
CREATE INDEX "CrmDisparoDestino_organizationId_chave_enviadoEm_idx" ON "public"."CrmDisparoDestino"("organizationId", "chave", "enviadoEm");

-- CreateIndex
CREATE INDEX "CrmDisparoDestino_userId_enviadoEm_idx" ON "public"."CrmDisparoDestino"("userId", "enviadoEm");

-- CreateIndex
CREATE INDEX "CrmDisparoDestino_contactId_idx" ON "public"."CrmDisparoDestino"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDisparoDestino_disparoId_chave_key" ON "public"."CrmDisparoDestino"("disparoId", "chave");

-- CreateIndex
CREATE INDEX "CrmDisparoDescadastro_organizationId_lidJid_idx" ON "public"."CrmDisparoDescadastro"("organizationId", "lidJid");

-- CreateIndex
CREATE UNIQUE INDEX "CrmDisparoDescadastro_organizationId_chave_key" ON "public"."CrmDisparoDescadastro"("organizationId", "chave");

-- AddForeignKey
ALTER TABLE "public"."CrmDisparoMidia" ADD CONSTRAINT "CrmDisparoMidia_disparoId_fkey" FOREIGN KEY ("disparoId") REFERENCES "public"."CrmDisparo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CrmDisparoDestino" ADD CONSTRAINT "CrmDisparoDestino_disparoId_fkey" FOREIGN KEY ("disparoId") REFERENCES "public"."CrmDisparo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CrmDisparoDestino" ADD CONSTRAINT "CrmDisparoDestino_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "public"."CrmContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

