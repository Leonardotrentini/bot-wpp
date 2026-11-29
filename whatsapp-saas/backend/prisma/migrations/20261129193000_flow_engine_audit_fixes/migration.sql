-- Exactly-once + A/B + delayed actions (audit fixes)

ALTER TABLE "CrmFlowRun" ADD COLUMN IF NOT EXISTS "triggerKey" TEXT;
ALTER TABLE "CrmFlowRun" ADD COLUMN IF NOT EXISTS "variantIndex" INTEGER;
ALTER TABLE "CrmFlowRun" ADD COLUMN IF NOT EXISTS "deliveryId" TEXT;
ALTER TABLE "CrmFlowRun" ADD COLUMN IF NOT EXISTS "stageBeforeId" TEXT;
ALTER TABLE "CrmFlowRun" ADD COLUMN IF NOT EXISTS "stageAfterId" TEXT;

-- Backfill triggerKey for existing rows so unique index can be created
UPDATE "CrmFlowRun"
SET "triggerKey" = 'legacy:' || "id"
WHERE "triggerKey" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "CrmFlowRun_flowId_conversationId_triggerKey_key"
  ON "CrmFlowRun"("flowId", "conversationId", "triggerKey");

CREATE INDEX IF NOT EXISTS "CrmFlowRun_deliveryId_idx" ON "CrmFlowRun"("deliveryId");

ALTER TABLE "CrmDelivery" ADD COLUMN IF NOT EXISTS "variantIndex" INTEGER;
ALTER TABLE "CrmDelivery" ADD COLUMN IF NOT EXISTS "flowRunId" TEXT;
ALTER TABLE "CrmDelivery" ADD COLUMN IF NOT EXISTS "actionType" TEXT;
ALTER TABLE "CrmDelivery" ADD COLUMN IF NOT EXISTS "actionPayload" JSONB;

CREATE INDEX IF NOT EXISTS "CrmDelivery_flowRunId_idx" ON "CrmDelivery"("flowRunId");

ALTER TABLE "CrmFlowSendMetric" ADD COLUMN IF NOT EXISTS "deliveryId" TEXT;
ALTER TABLE "CrmFlowSendMetric" ADD COLUMN IF NOT EXISTS "flowRunId" TEXT;
ALTER TABLE "CrmFlowSendMetric" ADD COLUMN IF NOT EXISTS "stageBeforeId" TEXT;
ALTER TABLE "CrmFlowSendMetric" ADD COLUMN IF NOT EXISTS "stageAfterId" TEXT;
ALTER TABLE "CrmFlowSendMetric" ADD COLUMN IF NOT EXISTS "replied" BOOLEAN;
ALTER TABLE "CrmFlowSendMetric" ADD COLUMN IF NOT EXISTS "repliedLatencySec" INTEGER;

CREATE INDEX IF NOT EXISTS "CrmFlowSendMetric_deliveryId_idx" ON "CrmFlowSendMetric"("deliveryId");
CREATE INDEX IF NOT EXISTS "CrmFlowSendMetric_flowRunId_idx" ON "CrmFlowSendMetric"("flowRunId");
