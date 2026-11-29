-- Importação de lista de contatos (CSV/XLSX/MCP)
CREATE TABLE IF NOT EXISTS "ImportBatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fileName" TEXT,
    "tagLote" TEXT,
    "status" TEXT NOT NULL DEFAULT 'committed',
    "createdBy" TEXT NOT NULL DEFAULT 'ui',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "matchedCount" INTEGER NOT NULL DEFAULT 0,
    "createdCount" INTEGER NOT NULL DEFAULT 0,
    "invalidCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "reportJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ImportBatch_userId_createdAt_idx" ON "ImportBatch"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "ImportBatch_userId_status_idx" ON "ImportBatch"("userId", "status");

CREATE TABLE IF NOT EXISTS "ImportBatchItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "phoneRaw" TEXT,
    "phoneNorm" TEXT,
    "status" TEXT NOT NULL,
    "contactId" TEXT,
    "tagsAdded" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "nameUpdated" BOOLEAN NOT NULL DEFAULT false,
    "notesAppended" BOOLEAN NOT NULL DEFAULT false,
    "stageAppliedId" TEXT,
    "error" TEXT,
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ImportBatchItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ImportBatchItem_batchId_status_idx" ON "ImportBatchItem"("batchId", "status");
CREATE INDEX IF NOT EXISTS "ImportBatchItem_contactId_idx" ON "ImportBatchItem"("contactId");

ALTER TABLE "ImportBatchItem" ADD CONSTRAINT "ImportBatchItem_batchId_fkey"
  FOREIGN KEY ("batchId") REFERENCES "ImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CrmContact" ADD COLUMN IF NOT EXISTS "importBatchId" TEXT;
CREATE INDEX IF NOT EXISTS "CrmContact_importBatchId_idx" ON "CrmContact"("importBatchId");

ALTER TABLE "CrmContact" ADD CONSTRAINT "CrmContact_importBatchId_fkey"
  FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ImportBatchItem" ADD CONSTRAINT "ImportBatchItem_contactId_fkey"
  FOREIGN KEY ("contactId") REFERENCES "CrmContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
