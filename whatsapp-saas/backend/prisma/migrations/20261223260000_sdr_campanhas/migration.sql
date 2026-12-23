-- Campanhas do SDR Vesto: qual campanha trouxe o lead e o vídeo "como funciona". Só acrescenta.
ALTER TABLE "CrmAiSdrState" ADD COLUMN IF NOT EXISTS "campanhaKey" TEXT;
CREATE TABLE IF NOT EXISTS "CrmAiSdrMidia" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "nome" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "tamanho" INTEGER NOT NULL,
  "dados" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CrmAiSdrMidia_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CrmAiSdrMidia_userId_idx" ON "CrmAiSdrMidia"("userId");
