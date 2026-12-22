-- Chave MiniMax da empresa (voz do agente). Só acrescenta colunas opcionais.
ALTER TABLE "OrganizationAgentKeys"
  ADD COLUMN IF NOT EXISTS "minimaxKeyEnc" TEXT,
  ADD COLUMN IF NOT EXISTS "minimaxLast4" TEXT,
  ADD COLUMN IF NOT EXISTS "minimaxStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "minimaxCheckedAt" TIMESTAMP(3);
