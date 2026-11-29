-- Modo de envio CAPI por empresa (substitui flags globais META_CTWA_*)

ALTER TABLE "MetaIntegration"
  ADD COLUMN IF NOT EXISTS "sendMode" TEXT NOT NULL DEFAULT 'pixel_site';

-- Todas as empresas: pixel_site (comportamento pré-93ad56c)
UPDATE "MetaIntegration" SET "sendMode" = 'pixel_site';

-- VESTO OFICIAL → automático por origem do lead
UPDATE "MetaIntegration"
SET "sendMode" = 'automatico_por_origem'
WHERE "userId" = 'cmwehh3490rbpmt01rfyypirl';
