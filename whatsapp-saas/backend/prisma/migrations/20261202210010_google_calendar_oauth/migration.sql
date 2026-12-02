-- Google Calendar OAuth (refresh token cifrado por org)
CREATE TABLE IF NOT EXISTS "OrganizationGoogleCalendar" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "connectedByUserId" TEXT,
    "refreshTokenEnc" TEXT NOT NULL,
    "refreshTokenLast4" TEXT,
    "accountEmail" TEXT,
    "calendarId" TEXT NOT NULL DEFAULT 'primary',
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrganizationGoogleCalendar_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OrganizationGoogleCalendar_organizationId_key"
  ON "OrganizationGoogleCalendar"("organizationId");

DO $$ BEGIN
  ALTER TABLE "OrganizationGoogleCalendar"
    ADD CONSTRAINT "OrganizationGoogleCalendar_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Override de modo SDR por conversa (draft|auto)
ALTER TABLE "CrmAiSdrState" ADD COLUMN IF NOT EXISTS "modeOverride" TEXT;
