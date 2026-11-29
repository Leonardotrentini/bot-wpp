-- Transcrição sob demanda de áudio (MCP)
CREATE TABLE IF NOT EXISTS "MessageTranscript" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "durationSec" INTEGER,
    "provider" TEXT NOT NULL DEFAULT 'openai',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MessageTranscript_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MessageTranscript_messageId_key" ON "MessageTranscript"("messageId");
CREATE INDEX IF NOT EXISTS "MessageTranscript_userId_createdAt_idx" ON "MessageTranscript"("userId", "createdAt");
