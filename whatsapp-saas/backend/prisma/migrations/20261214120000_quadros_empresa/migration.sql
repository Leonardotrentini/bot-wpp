-- Quadros da empresa: coluna "chave" liga o quadro do dono aos espelhos dos vendedores.
-- Aditivo e idempotente. Nada é apagado; nenhum id muda. (No deploy o `prisma db push` já cria a coluna.)
ALTER TABLE "public"."CrmQuadro" ADD COLUMN IF NOT EXISTS "chave" TEXT;
CREATE INDEX IF NOT EXISTS "CrmQuadro_chave_idx" ON "public"."CrmQuadro"("chave");
