-- Rollback dos quadros da empresa: remove só a coluna "chave" (quadros e etapas ficam; espelhos viram quadros comuns da conta).
DROP INDEX IF EXISTS "public"."CrmQuadro_chave_idx";
ALTER TABLE "public"."CrmQuadro" DROP COLUMN IF EXISTS "chave";
