ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "lastMessageUpdateAt" TIMESTAMP(3);
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "bridgeMode" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "bridgeModeAt" TIMESTAMP(3);
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "needsReconnectQr" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "needsReconnectQrAt" TIMESTAMP(3);
ALTER TABLE "WhatsAppConnection" ADD COLUMN IF NOT EXISTS "lastZombieAlertAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "WhatsAppConnection_bridgeMode_needsReconnectQr_idx"
  ON "WhatsAppConnection"("bridgeMode", "needsReconnectQr");
