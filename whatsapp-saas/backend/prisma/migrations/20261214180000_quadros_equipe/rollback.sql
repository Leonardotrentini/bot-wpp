-- Desfaz 20261214180000_quadros_equipe.
ALTER TABLE "public"."CrmQuadro" DROP COLUMN IF EXISTS "permissao";
ALTER TABLE "public"."CrmQuadro" DROP COLUMN IF EXISTS "naEquipe";
