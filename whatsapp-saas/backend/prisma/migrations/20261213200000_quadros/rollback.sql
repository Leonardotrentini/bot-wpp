-- Rollback dos Quadros. Não apaga etapas, contatos nem histórico: só remove a coluna quadroId,
-- a tabela CrmQuadro e a flag. Etapas de quadros extras voltam a aparecer todas no Kanban único da conta.
-- Antes: fazer deploy do código anterior (senão o Prisma Client novo procura as colunas).
-- Obs.: no Railway, reverter o schema.prisma e fazer deploy já faz isto via `prisma db push --accept-data-loss`.
ALTER TABLE "public"."CrmKanbanStage" DROP CONSTRAINT IF EXISTS "CrmKanbanStage_quadroId_fkey";
DROP INDEX IF EXISTS "public"."CrmKanbanStage_quadroId_sortOrder_idx";
ALTER TABLE "public"."CrmKanbanStage" DROP COLUMN IF EXISTS "quadroId";
DROP TABLE IF EXISTS "public"."CrmQuadro";
ALTER TABLE "public"."User" DROP COLUMN IF EXISTS "quadrosHabilitado";
