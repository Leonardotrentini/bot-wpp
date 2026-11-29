-- MCP OAuth 2.1 (DCR + PKCE + tokens vinculados ao userId)
CREATE TABLE IF NOT EXISTS "McpOAuthClient" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecret" TEXT,
    "clientIdIssuedAt" INTEGER,
    "clientSecretExpiresAt" INTEGER,
    "redirectUris" JSONB NOT NULL,
    "tokenEndpointAuthMethod" TEXT,
    "grantTypes" JSONB,
    "responseTypes" JSONB,
    "clientName" TEXT,
    "clientUri" TEXT,
    "logoUri" TEXT,
    "scope" TEXT,
    "contacts" JSONB,
    "tosUri" TEXT,
    "policyUri" TEXT,
    "jwksUri" TEXT,
    "jwks" JSONB,
    "softwareId" TEXT,
    "softwareVersion" TEXT,
    "metadata" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "McpOAuthClient_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthClient_clientId_key" ON "McpOAuthClient"("clientId");

CREATE TABLE IF NOT EXISTS "McpOAuthPendingAuth" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "state" TEXT,
    "scopes" TEXT[],
    "resource" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpOAuthPendingAuth_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthPendingAuth_requestId_key" ON "McpOAuthPendingAuth"("requestId");
CREATE INDEX IF NOT EXISTS "McpOAuthPendingAuth_expiresAt_idx" ON "McpOAuthPendingAuth"("expiresAt");

CREATE TABLE IF NOT EXISTS "McpOAuthAuthCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "scopes" TEXT[],
    "resource" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpOAuthAuthCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthAuthCode_code_key" ON "McpOAuthAuthCode"("code");
CREATE INDEX IF NOT EXISTS "McpOAuthAuthCode_clientId_idx" ON "McpOAuthAuthCode"("clientId");
CREATE INDEX IF NOT EXISTS "McpOAuthAuthCode_userId_idx" ON "McpOAuthAuthCode"("userId");
CREATE INDEX IF NOT EXISTS "McpOAuthAuthCode_expiresAt_idx" ON "McpOAuthAuthCode"("expiresAt");

CREATE TABLE IF NOT EXISTS "McpOAuthToken" (
    "id" TEXT NOT NULL,
    "accessTokenHash" TEXT NOT NULL,
    "refreshTokenHash" TEXT,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scopes" TEXT[],
    "resource" TEXT,
    "accessExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshExpiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpOAuthToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthToken_accessTokenHash_key" ON "McpOAuthToken"("accessTokenHash");
CREATE UNIQUE INDEX IF NOT EXISTS "McpOAuthToken_refreshTokenHash_key" ON "McpOAuthToken"("refreshTokenHash");
CREATE INDEX IF NOT EXISTS "McpOAuthToken_clientId_idx" ON "McpOAuthToken"("clientId");
CREATE INDEX IF NOT EXISTS "McpOAuthToken_userId_idx" ON "McpOAuthToken"("userId");
CREATE INDEX IF NOT EXISTS "McpOAuthToken_accessExpiresAt_idx" ON "McpOAuthToken"("accessExpiresAt");

ALTER TABLE "McpOAuthAuthCode"
  DROP CONSTRAINT IF EXISTS "McpOAuthAuthCode_userId_fkey";
ALTER TABLE "McpOAuthAuthCode"
  ADD CONSTRAINT "McpOAuthAuthCode_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "McpOAuthToken"
  DROP CONSTRAINT IF EXISTS "McpOAuthToken_userId_fkey";
ALTER TABLE "McpOAuthToken"
  ADD CONSTRAINT "McpOAuthToken_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
