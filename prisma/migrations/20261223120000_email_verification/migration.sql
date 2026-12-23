-- Credentials expire together. Keep only the two keyed digests, including for pending signups.
CREATE TABLE "EmailVerification" (
    "addressKey" TEXT PRIMARY KEY,
    "requestId" TEXT NOT NULL,
    "userId" INTEGER,
    "codeMac" BYTEA NOT NULL,
    "linkMac" BYTEA NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX "EmailVerification_expiresAt_idx" ON "EmailVerification" ("expiresAt");

CREATE TABLE "EmailVerificationEvent" (
    "id" BIGSERIAL PRIMARY KEY,
    "addressKey" TEXT NOT NULL,
    "isSend" BOOLEAN NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX "EmailVerificationEvent_addressKey_isSend_occurredAt_idx"
    ON "EmailVerificationEvent" ("addressKey", "isSend", "occurredAt");

CREATE INDEX "EmailVerificationEvent_occurredAt_idx" ON "EmailVerificationEvent" ("occurredAt");

-- A token issued by the previous provider must not authenticate after the upgrade.
DELETE FROM "VerificationToken";
