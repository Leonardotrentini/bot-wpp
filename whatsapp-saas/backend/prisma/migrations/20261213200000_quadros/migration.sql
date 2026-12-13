-- Quadros (vários Kanbans por conta). ADITIVA e IDEMPOTENTE: pode rodar mais de uma vez.
-- Não apaga nada e não muda id/ordem/cor/nome de nenhuma etapa, contato, tag, fluxo ou venda.
-- Deploy (Railway) aplica o DDL via `prisma db push`; o BACKFILL (2ª parte) roda com
--   node scripts/quadros-migrate.js --apply      (ou este arquivo inteiro no psql).
-- Rollback: rollback.sql nesta pasta.

-- ── DDL ────────────────────────────────────────────────────────────────
ALTER TABLE "public"."User" ADD COLUMN IF NOT EXISTS "quadrosHabilitado" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "public"."CrmQuadro" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "padrao" BOOLEAN NOT NULL DEFAULT false,
    "entradaDeLeads" BOOLEAN NOT NULL DEFAULT false,
    "arquivado" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CrmQuadro_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CrmQuadro_userId_ordem_idx" ON "public"."CrmQuadro"("userId", "ordem");

ALTER TABLE "public"."CrmKanbanStage" ADD COLUMN IF NOT EXISTS "quadroId" TEXT;
CREATE INDEX IF NOT EXISTS "CrmKanbanStage_quadroId_sortOrder_idx" ON "public"."CrmKanbanStage"("quadroId", "sortOrder");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmKanbanStage_quadroId_fkey') THEN
    ALTER TABLE "public"."CrmKanbanStage" ADD CONSTRAINT "CrmKanbanStage_quadroId_fkey"
      FOREIGN KEY ("quadroId") REFERENCES "public"."CrmQuadro"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ── BACKFILL ───────────────────────────────────────────────────────────
-- 1) Quadro "Principal" (padrão + entrada de leads) para cada conta que ainda não tem quadro padrão.
--    id determinístico (qdp_<userId>) → rodar de novo não duplica.
INSERT INTO "public"."CrmQuadro" ("id", "userId", "nome", "ordem", "padrao", "entradaDeLeads", "arquivado", "updatedAt")
SELECT 'qdp_' || u."id", u."id", 'Principal', 0, true, true, false, CURRENT_TIMESTAMP
FROM "public"."User" u
WHERE NOT EXISTS (SELECT 1 FROM "public"."CrmQuadro" q WHERE q."userId" = u."id" AND q."padrao" = true)
ON CONFLICT ("id") DO NOTHING;

-- 2) Liga ao quadro padrão toda etapa sem quadro. Só a coluna quadroId muda (id, nome, ordem, cor intactos).
UPDATE "public"."CrmKanbanStage" s
SET "quadroId" = q."id"
FROM "public"."CrmQuadro" q
WHERE s."quadroId" IS NULL AND q."userId" = s."userId" AND q."padrao" = true;
