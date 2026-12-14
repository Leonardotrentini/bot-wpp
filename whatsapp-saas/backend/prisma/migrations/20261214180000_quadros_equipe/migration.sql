-- Quadros da empresa: equipe e permissão por quadro (só nos espelhos dos vendedores). Aditiva.
ALTER TABLE "public"."CrmQuadro" ADD COLUMN IF NOT EXISTS "naEquipe" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "public"."CrmQuadro" ADD COLUMN IF NOT EXISTS "permissao" TEXT NOT NULL DEFAULT 'usar';
