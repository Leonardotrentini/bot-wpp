-- SDR: conversa ativa + Aceitar e continuar + motivos de bloqueio no rascunho
ALTER TABLE "CrmAiSdrState" ADD COLUMN IF NOT EXISTS "autoContinueUntil" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "CrmAiSdrState_autoContinueUntil_idx" ON "CrmAiSdrState"("autoContinueUntil");

ALTER TABLE "CrmAiSdrDraft" ADD COLUMN IF NOT EXISTS "blockReason" TEXT;
ALTER TABLE "CrmAiSdrDraft" ADD COLUMN IF NOT EXISTS "notifiedAt" TIMESTAMP(3);
ALTER TABLE "CrmAiSdrDraft" ADD COLUMN IF NOT EXISTS "lastRemindedAt" TIMESTAMP(3);
