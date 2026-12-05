BEGIN;

-- Historical coordinates are preserved with unknown commercial provenance.
ALTER TABLE "order_tickets"
  ADD COLUMN "delivery_destination_provenance" TEXT,
  ADD COLUMN "delivery_destination_revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "delivery_logistics_latitude" DECIMAL(10,7),
  ADD COLUMN "delivery_logistics_longitude" DECIMAL(10,7),
  ADD COLUMN "delivery_logistics_received_at" TIMESTAMP(3);

ALTER TABLE "delivery_location_inbox" ADD COLUMN "matched_destination_revision" INTEGER, ADD COLUMN "review_reason" TEXT;
ALTER TABLE "delivery_pricing_audits" ADD COLUMN "destination_revision" INTEGER;

ALTER TABLE "order_tickets" ADD CONSTRAINT "order_tickets_logistics_pair_check" CHECK (
  ("delivery_logistics_latitude" IS NULL AND "delivery_logistics_longitude" IS NULL AND "delivery_logistics_received_at" IS NULL)
  OR ("delivery_logistics_latitude" IS NOT NULL AND "delivery_logistics_longitude" IS NOT NULL
    AND "delivery_logistics_received_at" IS NOT NULL
    AND "delivery_logistics_latitude" BETWEEN -90 AND 90 AND "delivery_logistics_longitude" BETWEEN -180 AND 180)
);
ALTER TABLE "order_tickets" ADD CONSTRAINT "order_tickets_destination_provenance_check" CHECK (
  "delivery_destination_provenance" IS NULL OR
  ("delivery_destination_provenance" IN ('FREE_ZONE_TEXT', 'CHECKOUT_ADDRESS') AND "delivery_latitude" IS NULL AND "delivery_longitude" IS NULL)
  OR ("delivery_destination_provenance" IN ('CHECKOUT_COORDINATES', 'SERVER_GEOCODING', 'GOOGLE_PLACE', 'ORS_PLACE')
    AND "delivery_latitude" IS NOT NULL AND "delivery_longitude" IS NOT NULL
    AND "delivery_latitude" BETWEEN -90 AND 90 AND "delivery_longitude" BETWEEN -180 AND 180)
);

COMMIT;
