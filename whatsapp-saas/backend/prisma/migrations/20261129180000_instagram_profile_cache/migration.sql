-- Cache Business Discovery (MCP avaliar_instagram)
CREATE TABLE IF NOT EXISTS "InstagramProfileCache" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "payload" JSONB,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InstagramProfileCache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "InstagramProfileCache_orgId_username_key"
  ON "InstagramProfileCache"("orgId", "username");

CREATE INDEX IF NOT EXISTS "InstagramProfileCache_orgId_expiresAt_idx"
  ON "InstagramProfileCache"("orgId", "expiresAt");

CREATE INDEX IF NOT EXISTS "InstagramProfileCache_expiresAt_idx"
  ON "InstagramProfileCache"("expiresAt");
