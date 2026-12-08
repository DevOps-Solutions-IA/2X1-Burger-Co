#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
pg_bin="${FC05_PG_BIN:-$(pg_config --bindir)}"
scratch="$(mktemp -d /tmp/fc05-automatic-notice-db.XXXXXX)"
trap 'rm -rf -- "$scratch"' EXIT
"$pg_bin/initdb" -D "$scratch/cluster" -U fc05_sql_test -A trust --no-locale -E UTF8 > "$scratch/init.log"

# Single-user PostgreSQL runs the real SQL engine without opening any socket.
# Double newlines separate statements in -j mode. Preserve single newlines within PL/pgSQL.
migration="$repo/prisma/migrations/20261207010000_whatsapp_automatic_notices/migration.sql"
awk 'NF {print} END {print ""}' "$migration" > "$scratch/check.sql"
cat >> "$scratch/check.sql" <<'SQL'
DO $test$
BEGIN
  INSERT INTO whatsapp_automatic_notices
    ("key", "event", "sourceId", "sourceVersion", "occurredAt", "actorId", "policyHash", "status", "expiresAt", "nextCheckAt")
  VALUES ('fc05:DELIVERY_KITCHEN_EXIT:test-order', 'DELIVERY_KITCHEN_EXIT', 'test-order', 4, now(), 'test-only', 'policy',
          'PENDING', now() + interval '15 minutes', now());
  INSERT INTO whatsapp_automatic_notice_transitions (id, "noticeKey", status)
  VALUES ('audit-1', 'fc05:DELIVERY_KITCHEN_EXIT:test-order', 'PENDING');
  BEGIN
    INSERT INTO whatsapp_automatic_notices SELECT * FROM whatsapp_automatic_notices;
    RAISE EXCEPTION 'duplicate was accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE whatsapp_automatic_notices SET "sourceVersion" = 5;
    RAISE EXCEPTION 'mutable source binding';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE whatsapp_automatic_notices SET status = 'DELIVERED';
    RAISE EXCEPTION 'delivery without evidence';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE whatsapp_automatic_notices SET status = 'IN_FLIGHT', "attemptId" = 'attempt-1', "leaseUntil" = now(),
    "authorizationId" = 'authorization-1', "payloadHash" = 'payload', "quotaDay" = '2026-12-07',
    "quotaAccountHash" = 'account', "quotaRecipientHash" = 'recipient' WHERE status = 'PENDING';
  IF NOT FOUND THEN RAISE EXCEPTION 'CAS claim failed'; END IF;
  UPDATE whatsapp_automatic_notices SET status = 'IN_FLIGHT' WHERE status = 'PENDING';
  IF FOUND THEN RAISE EXCEPTION 'duplicate CAS claim'; END IF;
  BEGIN
    UPDATE whatsapp_automatic_notices SET status = 'ACCEPTED', "providerMessageHash" = 'message', "acceptedAt" = now();
    RAISE EXCEPTION 'acceptance without evidence';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE whatsapp_automatic_notices SET status = 'ACCEPTED', "providerMessageHash" = 'message',
    "acceptanceHash" = 'acceptance-receipt', "acceptedAt" = now();
  BEGIN
    UPDATE whatsapp_automatic_notices SET status = 'DELIVERED', "deliveredAt" = now();
    RAISE EXCEPTION 'delivery without receipt';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE whatsapp_automatic_notices SET status = 'DELIVERED', "deliveredAt" = now(), "receiptHash" = 'verified-receipt';
  BEGIN
    UPDATE whatsapp_automatic_notices SET status = 'PENDING';
    RAISE EXCEPTION 'terminal row reopened';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM whatsapp_automatic_notices;
    RAISE EXCEPTION 'audited row deleted';
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL;
  END;
END
$test$;

SELECT 'FC05_SQL_CHECKS_OK' AS result
  WHERE EXISTS (SELECT 1 FROM whatsapp_automatic_notices WHERE status = 'DELIVERED');

SQL
"$pg_bin/postgres" --single -D "$scratch/cluster" -j postgres < "$scratch/check.sql" > "$scratch/db.log" 2>&1
if ! rg -q 'FC05_SQL_CHECKS_OK' "$scratch/db.log" || rg -q 'ERROR:|FATAL:|PANIC:' "$scratch/db.log"; then
  cat "$scratch/db.log"
  exit 1
fi
printf 'FC05 PostgreSQL: migration, unique key, CAS, evidence, immutable bindings and terminal states verified.\n'
