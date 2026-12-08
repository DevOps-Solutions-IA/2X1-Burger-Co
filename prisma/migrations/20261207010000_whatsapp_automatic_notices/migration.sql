CREATE TABLE "whatsapp_automatic_notices" (
    "key" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceVersion" INTEGER NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "actorId" TEXT NOT NULL,
    "policyHash" TEXT NOT NULL,
    "facts" JSONB,
    "factsHash" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "nextCheckAt" TIMESTAMP(3) NOT NULL,
    "leaseUntil" TIMESTAMP(3),
    "attemptId" TEXT,
    "authorizationId" TEXT,
    "payloadHash" TEXT,
    "documentHash" TEXT,
    "quotaAccountHash" TEXT,
    "quotaRecipientHash" TEXT,
    "quotaDay" TEXT,
    "providerMessageHash" TEXT,
    "acceptanceHash" TEXT,
    "receiptHash" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "whatsapp_automatic_notices_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "whatsapp_automatic_notices_event_check" CHECK ("event" IN ('PURCHASE','PAYMENT','TAKEAWAY_SERVED','DELIVERY_KITCHEN_EXIT','CASH_CLOSED','TAKEAWAY_REMINDER','DELIVERY_REMINDER')),
    CONSTRAINT "whatsapp_automatic_notices_status_check" CHECK ("status" IN ('PENDING','IN_FLIGHT','ACCEPTED','DELIVERED','ERROR','UNKNOWN','SUPPRESSED','EXPIRED')),
    CONSTRAINT "whatsapp_automatic_notices_dispatch_check" CHECK (
      ("status" NOT IN ('IN_FLIGHT','UNKNOWN','ACCEPTED','DELIVERED') OR
        ("attemptId" IS NOT NULL AND "leaseUntil" IS NOT NULL AND "authorizationId" IS NOT NULL AND "payloadHash" IS NOT NULL AND
         "quotaAccountHash" IS NOT NULL AND "quotaRecipientHash" IS NOT NULL AND "quotaDay" IS NOT NULL)) AND
      ("status" NOT IN ('ACCEPTED','DELIVERED') OR ("providerMessageHash" IS NOT NULL AND "acceptanceHash" IS NOT NULL AND "acceptedAt" IS NOT NULL)) AND
      ("status" <> 'DELIVERED' OR ("receiptHash" IS NOT NULL AND "deliveredAt" >= "acceptedAt" AND "deliveredAt" IS NOT NULL))
    )
);
CREATE INDEX "whatsapp_automatic_notices_status_nextCheckAt_idx" ON "whatsapp_automatic_notices"("status", "nextCheckAt");
CREATE INDEX "whatsapp_automatic_notices_sourceId_event_idx" ON "whatsapp_automatic_notices"("sourceId", "event");
CREATE INDEX "whatsapp_automatic_notices_daily_quota_idx" ON "whatsapp_automatic_notices"("quotaAccountHash", "quotaDay", "quotaRecipientHash");
CREATE UNIQUE INDEX "whatsapp_automatic_notices_providerMessageHash_key" ON "whatsapp_automatic_notices"("providerMessageHash");

CREATE TABLE "whatsapp_automatic_notice_transitions" (
    "id" TEXT NOT NULL,
    "noticeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "whatsapp_automatic_notice_transitions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "whatsapp_automatic_notice_transitions_noticeKey_fkey" FOREIGN KEY ("noticeKey")
        REFERENCES "whatsapp_automatic_notices"("key") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "whatsapp_automatic_notice_transitions_noticeKey_createdAt_idx" ON "whatsapp_automatic_notice_transitions"("noticeKey", "createdAt");


CREATE FUNCTION fc05_automatic_notice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(OLD."key", OLD."event", OLD."sourceId", OLD."sourceVersion", OLD."occurredAt",
         OLD."actorId", OLD."policyHash", OLD."facts", OLD."factsHash", OLD."expiresAt")
      IS DISTINCT FROM
     ROW(NEW."key", NEW."event", NEW."sourceId", NEW."sourceVersion", NEW."occurredAt",
         NEW."actorId", NEW."policyHash", NEW."facts", NEW."factsHash", NEW."expiresAt") THEN
    RAISE EXCEPTION 'FC05 notice binding is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" NOT IN ('PENDING', 'IN_FLIGHT', 'ACCEPTED')
     OR (OLD."status" = 'PENDING' AND NEW."status" NOT IN ('PENDING','IN_FLIGHT','ERROR','SUPPRESSED','EXPIRED'))
     OR (OLD."status" = 'IN_FLIGHT' AND NEW."status" NOT IN ('ACCEPTED','ERROR','SUPPRESSED','UNKNOWN'))
     OR (OLD."status" = 'ACCEPTED' AND NEW."status" NOT IN ('ACCEPTED','DELIVERED')) THEN
    RAISE EXCEPTION 'FC05 notice transition forbidden' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" <> 'PENDING' AND
     ROW(OLD."attemptId", OLD."leaseUntil", OLD."authorizationId", OLD."payloadHash", OLD."documentHash",
         OLD."quotaAccountHash", OLD."quotaRecipientHash", OLD."quotaDay")
      IS DISTINCT FROM
     ROW(NEW."attemptId", NEW."leaseUntil", NEW."authorizationId", NEW."payloadHash", NEW."documentHash",
         NEW."quotaAccountHash", NEW."quotaRecipientHash", NEW."quotaDay") THEN
    RAISE EXCEPTION 'FC05 attempt binding is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'ACCEPTED' AND
     ROW(OLD."providerMessageHash", OLD."acceptanceHash", OLD."acceptedAt") IS DISTINCT FROM
     ROW(NEW."providerMessageHash", NEW."acceptanceHash", NEW."acceptedAt") THEN
    RAISE EXCEPTION 'FC05 acceptance evidence is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fc05_automatic_notice_guard BEFORE UPDATE ON "whatsapp_automatic_notices"
    FOR EACH ROW EXECUTE FUNCTION fc05_automatic_notice_guard();
