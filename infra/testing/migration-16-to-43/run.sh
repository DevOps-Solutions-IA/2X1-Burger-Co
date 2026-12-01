#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
# Explicitly a synthetic laboratory. No external database URL is accepted.
[[ $# == 1 && -d "$1" ]] || { echo 'Usage: run.sh EXISTING_EVIDENCE_DIRECTORY_OUTSIDE_REPO' >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
D=$(git -C "$HERE" rev-parse --show-toplevel)
D=$(realpath "$D")
DEST=$(realpath "$1")
case "$DEST/" in "$D/"*) echo 'Evidence must be outside the checkout' >&2; exit 2;; esac
SHA=$(git -C "$D" rev-parse HEAD)
test -z "$(git -C "$D" status --porcelain)"
O=$(mktemp -d "$DEST/migration16to43.XXXXXXXX")
printf '%s\n' "$O"
printf '%s\n' "$SHA" > "$O/candidate.sha"
(cd "$D"; node infra/schema/migration-expectation.mjs) > "$O/migration-inventory.json"
cp "$HERE/fixtures.sql" "$HERE/reconcile.sql" "$O/"

QA=sha256:d0f81d4c2aae31889316bf389dcf26dacc9b90281e3f465416d52865097f3b05
PG_IMAGE=postgres:16-alpine@sha256:57c72fd2a128e416c7fcc499958864df5301e940bca0a56f58fddf30ffc07777
PG=''; T=$(mktemp -d /tmp/f36-migration-lab.XXXXXXXX)
finish(){ rc=$?; if [[ -n "$PG" ]]; then docker rm -fv "$PG" >/dev/null || rc=1; fi; rm -rf "$T"; printf 'EXIT_CODE=%s\nFINISHED=%s\n' "$rc" "$(date -u +%FT%TZ)"; exit "$rc"; }
trap finish EXIT
exec > >(tee "$O/execution.log") 2>&1
printf 'STARTED=%s\nSOURCE=%s\nSCOPE=SYNTHETIC_POPULATED_16_TO_43_ONLY\n' "$(date -u +%FT%TZ)" "$SHA"
test "$(git -C "$D" rev-parse HEAD)" = "$SHA"
test -z "$(git -C "$D" status --porcelain)"
docker image inspect "$QA" "$PG_IMAGE" >/dev/null
git -C "$D" archive "$SHA" prisma | tar -xf - -C "$T"
mkdir -p "$T/frontier/migrations"
cp "$T/prisma/schema.prisma" "$T/frontier/"; cp "$T/prisma/migrations/migration_lock.toml" "$T/frontier/migrations/"
python3 - "$T" "$O" <<'PY'
import pathlib,sys,shutil,json,hashlib
T,O=map(pathlib.Path,sys.argv[1:]);rows=json.loads((O/'migration-inventory.json').read_text())['inventory'];assert len(rows)==43
for i,r in enumerate(rows):
 p=T/'prisma/migrations'/r['name'];assert hashlib.sha256((p/'migration.sql').read_bytes()).hexdigest()==r['checksum'];
 if i<16:shutil.copytree(p,T/'frontier/migrations'/r['name'])
PY
# Permit the isolated non-root image to read only the versioned Prisma sources.
chmod -R a+rX "$T/prisma" "$T/frontier"
chmod a+rx "$T"
PW=$(openssl rand -hex 32)
PG=$(docker run -d --pull=never --network none --label 2x1.qa.run=f36-migration-readiness --tmpfs /var/lib/postgresql/data:rw,nosuid,size=1g -e POSTGRES_USER=lab -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB=pos_global_adjustment_migration_lab_test "$PG_IMAGE" -p 55469)
test "$(docker inspect "$PG" --format '{{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}')" = 'none 0'
for n in $(seq 1 50); do if docker exec "$PG" pg_isready -p 55469 -U lab >/dev/null 2>&1; then break; fi; sleep 1; done
docker exec "$PG" pg_isready -p 55469 -U lab
URL="postgresql://lab:$PW@127.0.0.1:55469/pos_global_adjustment_migration_lab_test?schema=public"
run_prisma(){ docker run --rm --pull=never --network "container:$PG" --cap-drop ALL --security-opt no-new-privileges --label 2x1.qa.run=f36-migration-readiness -v "$T:/lab:ro" -e "DATABASE_URL=$URL" "$QA" node /app/node_modules/prisma/build/index.js migrate deploy --schema "/lab/$1/schema.prisma"; }
query(){ docker exec -i "$PG" psql -XqAt -F '|' -p 55469 -U lab -d pos_global_adjustment_migration_lab_test -v ON_ERROR_STOP=1 "$@"; }
migrations(){ query -c 'SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"'; }
docker ps --filter name=2x1-local-integrated --format '{{.Names}} {{.ID}}' > "$O/runtime-before.txt"
run_prisma frontier > "$O/frontier16.log" 2>&1
migrations > "$O/before16.tsv"
test "$(wc -l < "$O/before16.tsv")" -eq 16
query < "$O/fixtures.sql" > "$O/fixture.log"
query < "$O/reconcile.sql" > "$O/before-data.tsv"
run_prisma prisma > "$O/upgrade27.log" 2>&1
migrations > "$O/after43.tsv"
query < "$O/reconcile.sql" > "$O/after-data.tsv"
cmp "$O/before-data.tsv" "$O/after-data.tsv"
python3 - "$O" <<'PY'
import pathlib,json,sys
O=pathlib.Path(sys.argv[1]);rows=json.loads((O/'migration-inventory.json').read_text())['inventory'];expected=[r['name']+'|'+r['checksum'] for r in rows];a=(O/'before16.tsv').read_text().splitlines();b=(O/'after43.tsv').read_text().splitlines();assert a==expected[:16];assert b==expected;assert len(set(b)-set(a))==27
PY
test "$(query -c 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL')" = 0
run_prisma prisma > "$O/idempotence.log" 2>&1
migrations > "$O/idempotent43.tsv"
cmp "$O/after43.tsv" "$O/idempotent43.tsv"
query < "$O/reconcile.sql" > "$O/idempotent-data.tsv"
cmp "$O/after-data.tsv" "$O/idempotent-data.tsv"
grep -Fxq 'paid_mismatch|0|expected_zero' "$O/after-data.tsv"; grep -Fxq 'unvalidated_fk|0|expected_zero' "$O/after-data.tsv"
test "$(query -c 'SELECT count(*) FROM sale_inventory_debits')" = 0
docker ps --filter name=2x1-local-integrated --format '{{.Names}} {{.ID}}' > "$O/runtime-after.txt"
cmp "$O/runtime-before.txt" "$O/runtime-after.txt"
(cd "$O"; sha256sum candidate.sha migration-inventory.json fixtures.sql reconcile.sql before16.tsv after43.tsv idempotent43.tsv before-data.tsv after-data.tsv idempotent-data.tsv runtime-before.txt runtime-after.txt > result-checksums.sha256; sha256sum -c result-checksums.sha256)
printf 'MIGRATION_16_TO_43=PASS\n27_PENDING_APPLIED=PASS\n43_CHECKSUMS=PASS\nPOPULATED_FINANCIAL_AND_STOCK_RECONCILIATION=PASS\nIDEMPOTENCE=PASS\nNO_INVENTED_LEGACY_DEBIT_LINKS=PASS\nLIVE_RUNTIME_UNCHANGED=PASS\nPRODUCTION_RESTORE=NOT_TESTED\n'
