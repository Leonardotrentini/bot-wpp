-- Nomes e situação das vozes próprias (MiniMax). Só acrescenta uma coluna opcional.
ALTER TABLE "OrganizationAgentKeys" ADD COLUMN IF NOT EXISTS "minimaxVoices" JSONB;
