-- Soft-archive de contatos CRM (não apaga WhatsApp/Evolution)
ALTER TABLE "CrmContact" ADD COLUMN IF NOT EXISTS "archived" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CrmContact" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "CrmContact_userId_archived_idx" ON "CrmContact"("userId", "archived");

CREATE TABLE IF NOT EXISTS "CrmArchiveBatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL DEFAULT 'ui',
    "actorUserId" TEXT,
    "filterJson" JSONB,
    "count" INTEGER NOT NULL DEFAULT 0,
    "tagApplied" TEXT,
    "contactIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sampleJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrmArchiveBatch_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CrmArchiveBatch_userId_createdAt_idx" ON "CrmArchiveBatch"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "CrmArchiveBatch_userId_action_idx" ON "CrmArchiveBatch"("userId", "action");
