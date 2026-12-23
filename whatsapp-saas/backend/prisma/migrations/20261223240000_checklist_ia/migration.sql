-- Checklist analisado por IA: título e situação escritos a partir da conversa.
ALTER TABLE "CrmChecklistDia" ADD COLUMN "analisadas" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "CrmChecklistItem" ADD COLUMN "titulo" TEXT;
ALTER TABLE "CrmChecklistItem" ADD COLUMN "situacao" TEXT;
