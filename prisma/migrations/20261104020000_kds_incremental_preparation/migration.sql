-- Nullable operational evidence only. Historical rows are not reclassified.
ALTER TABLE "order_tickets"
ADD COLUMN "kitchen_served_snapshot" JSONB,
ADD COLUMN "kitchen_pending_since" TIMESTAMP(3);
