-- Migration 40: explicit adjustments; historical prices and totals are untouched.
ALTER TABLE "order_tickets"
  ADD COLUMN "manual_charge" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "discount" DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE "sales"
  ADD COLUMN "manual_charge" DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE "order_tickets" ADD CONSTRAINT "order_tickets_adjustment_nonnegative"
  CHECK ("manual_charge" >= 0 AND "discount" >= 0 AND ("manual_charge" = 0 OR "discount" = 0));
ALTER TABLE "sales" ADD CONSTRAINT "sales_manual_charge_nonnegative"
  CHECK ("manual_charge" >= 0);
