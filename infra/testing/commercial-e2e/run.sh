#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
# Versioned replay of the 45-file commercial laboratory certification.
# Only locally built test artifacts; never accepts a database URL.
[[ $# == 2 ]] || { echo 'Usage: run.sh ARTIFACT_RECORD_JSON EXISTING_EVIDENCE_DIRECTORY' >&2; exit 2; }
RUNNER=$(realpath -- "$0")
HERE=$(dirname "$RUNNER")
TREE=$(git -C "$HERE" rev-parse --show-toplevel)
TREE=$(realpath "$TREE")
RECORD=$(realpath -- "$1")
DEST=$(realpath -- "$2")
test -f "$RECORD"; test -d "$DEST"
case "$DEST/" in "$TREE/"*) echo 'Evidence must remain outside the checkout' >&2; exit 2;; esac
SHA=$(jq -er '.manifest.commitSha' "$RECORD")
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]]
RUNTIME_SHA="$SHA"
cd "$TREE"
test -z "$(git status --porcelain)"
# Allow only the exact artifact source, plus this independently versioned runner.
git merge-base --is-ancestor "$SHA" HEAD
test -z "$(git diff --name-only "$SHA" HEAD -- . ':!infra/testing/commercial-e2e')"
test "$(docker context show)" = default
RUN=comm-$(date -u +%Y%m%d%H%M%S)-$(openssl rand -hex 4)
[[ "$RUN" =~ ^[a-z0-9-]+$ ]]
test -z "$(docker ps -aq --filter "label=2x1.qa.run=$RUN")"
test -z "$(docker network ls -q --filter "name=^2x1-qa-net-$RUN$")"
OUT="$DEST/$RUN"
mkdir "$OUT" "$OUT/cases"
echo "EVIDENCIA=$OUT"
exec > >(tee "$OUT/execution.log") 2>&1
trap 'rc=$?; printf "EXIT_CODE=%s\n" "$rc"; exit "$rc"' EXIT
cd "$TREE"
test "$(git rev-parse "$SHA^{commit}")" = "$SHA"
test -z "$(git status --porcelain)"
test "$(docker context show)" = default
test "$SHA" = "$RUNTIME_SHA"
printf 'RUN_ID=%s\nTEST_SOURCE=%s\nRUNTIME_SOURCE=%s\nSTARTED=%s\n' "$RUN" "$SHA" "$RUNTIME_SHA" "$(date -u +%FT%TZ)"

test -f "$RECORD"
cp "$RECORD" "$OUT/artifact-record.json"
jq -e --arg sha "$RUNTIME_SHA" '.manifest.commitSha==$sha and .manifest.dirtyBuild==false and .manifest.environment=="test" and .manifest.schemaMigrationCount==43 and .provenance.registryPushAuthorized==false' "$RECORD" >/dev/null
API=$(jq -er '.api.digest' "$RECORD")
WEB=$(jq -er '.web.digest' "$RECORD")
for IMAGE in "$API" "$WEB"; do
  test "$(docker image inspect "$IMAGE" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$RUNTIME_SHA"
done
# F40.4: preserve exact fixture/schema identity and prove the updated QA
# image was rebuilt for the exact remediated lockfile, rather than assuming
# compatibility with the historical image.
test "$SHA" = a7eac924dfec82cdb1588e0e80f440c0c27e2299
git diff --exit-code 0505b34cd9c92366959b393fb1a8b7d980ec7831 "$SHA" -- prisma infra/testing/ephemeral-fixtures.ts
node "$HERE/verify-f40.12-ephemeral.mjs" "$SHA" "$HERE/f40.12-ephemeral-qa-identity.json"
QA=$(jq -er '.imageId' "$HERE/f40.12-ephemeral-qa-identity.json")
[[ "$QA" =~ ^sha256:[a-f0-9]{64}$ ]]
test "$(docker image inspect "$QA" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$SHA"
test "$(docker image inspect "$QA" --format '{{index .Config.Labels "io.2x1.qa.predecessor"}}')" = sha256:42bb76d2fec42c3241577f5f60183924255c02c76e645b3111480f7845ef3dde
mapfile -t QA_SOURCE_PATHS < <(jq -r '.sourceHashes | keys[]' "$HERE/f40.12-ephemeral-qa-identity.json")
test "${#QA_SOURCE_PATHS[@]}" -eq 29
docker run --rm --pull=never --network none --entrypoint sha256sum "$QA" "${QA_SOURCE_PATHS[@]}" > "$OUT/qa-source-observed.sha256"
for path in "${QA_SOURCE_PATHS[@]}"; do
  printf '%s  %s\n' "$(git show "$SHA:$path" | sha256sum | cut -d' ' -f1)" "$path"
done > "$OUT/qa-source-expected.sha256"
cmp "$OUT/qa-source-expected.sha256" "$OUT/qa-source-observed.sha256"
docker run --rm --pull=never --network none --entrypoint sh "$QA" -ec 'test "$(pnpm exec playwright --version)" = "Version 1.58.2" && test "$(pnpm -v)" = "10.16.0"'
cp "$HERE/f40.12-ephemeral-qa-identity.json" "$OUT/qa-identity.json"
sha256sum "$RUNNER" > "$OUT/runner.sha256"
COMPLETE=false
CONTEXT=""

runtime_state() {
  for C in \
    2x1-local-integrated-web-1 \
    2x1-local-integrated-api-1 \
    2x1-local-integrated-postgres-1
  do
    docker inspect "$C" \
      --format '{{.Name}} {{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}'
  done
}

runtime_state > "$OUT/runtime-before.txt"

finish() {
  RC=$?
  set +e

  mapfile -t OWN < <(
    docker ps -aq --filter "label=2x1.qa.run=$RUN"
  )

  if [ "${#OWN[@]}" -gt 0 ]; then
    docker rm -f -v "${OWN[@]}" >/dev/null || RC=1
  fi

  if [ -n "$CONTEXT" ] &&
     [[ "$CONTEXT" == /tmp/2x1-e2e-extra.* ]]
  then
    rm -rf -- "$CONTEXT"
  fi

  if [ -n "${NET:-}" ]; then
    docker network rm "$NET" >/dev/null 2>&1 || RC=1
  fi

  if [ -n "$(docker ps -aq --filter "label=2x1.qa.run=$RUN")" ] ||
     [ -n "$(docker network ls -q --filter "name=^2x1-qa-net-$RUN$")" ]; then
    echo "QA RESIDUAL RESOURCES"
    RC=1
  fi
  if runtime_state > "$OUT/runtime-after.txt" &&
     cmp -s "$OUT/runtime-before.txt" "$OUT/runtime-after.txt"
  then
    echo "SISTEMA 3301: INTACTO"
  else
    echo "ALERTA: REVISAR SISTEMA 3301"
    RC=1
  fi

  if [ "$RC" -ne 0 ] || [ "$COMPLETE" != true ]
  then
    COMPLETE=false
    RC=1
  else
    echo "FULL COMMERCIAL 45-FILE CERTIFICATION: PASS"
  fi

  echo "FINISHED=$(date -u +%FT%TZ)"
  echo "COMPLETE=$COMPLETE"
  echo "EXIT_CODE=$RC"
  echo "EVIDENCIA=$OUT"

  exit "$RC"
}

trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM


CONTEXT=$(mktemp -d /tmp/2x1-e2e-extra.XXXXXX)
chmod 755 "$CONTEXT"
(umask 022; git archive "$SHA" tests/e2e | tar -x -C "$CONTEXT")
PATCH_MOUNTS=(--mount "type=bind,src=$CONTEXT/tests/e2e,dst=/app/tests/e2e,readonly")
(cd "$CONTEXT"; find tests/e2e -type f -print0 | sort -z | xargs -0 sha256sum) > "$OUT/repair-inputs.sha256"
python3 - "$HERE/execution-plan-f40.12-report.json" "$OUT" "$SHA" <<'PY_PLAN'
import hashlib
import json
import sys
import subprocess
from pathlib import Path
prior, output = map(Path, sys.argv[1:3])
sha = sys.argv[3]
plan = json.loads(prior.read_text())
assert len(plan) == len({row["id"] for row in plan}) == len({row["file"] for row in plan}) == 45
assert any(row["id"] == "001" and row["file"] == "tests/e2e/app.spec.ts" for row in plan)
for row in plan:
    path = Path(row["file"])
    assert path.parent == Path("tests/e2e") and path.name.endswith(".spec.ts")
    data = subprocess.check_output(["git", "show", f"{sha}:{path}"])
    assert row["sha256"] == hashlib.sha256(data).hexdigest(), f"Unreviewed test source: {path}"
    assert row["profile"] in {"legacy", "worker"}
(output / "execution-plan.json").write_text(json.dumps(plan, indent=2) + "\n")
(output / "execution-plan.tsv").write_text("".join(
    f'{r["id"]}\t{r["profile"]}\t{r["file"]}\n' for r in plan))
PY_PLAN
cat > "$OUT/qa-playwright-r2.config.ts" <<'TS_R2'
import { defineConfig, devices } from '@playwright/test';

const spec = process.env.QA_SPEC;
const authFile = process.env.PLAYWRIGHT_AUTH_FILE;
const auth = process.env.QA_AUTH_MODE === 'noserver';

if (!spec || !spec.startsWith('tests/e2e/') ||
    !spec.endsWith('.spec.ts') ||
    spec.split('/').some(part => part === '..' || part === '.')) {
  throw Error('Invalid spec');
}

if (process.env.QA_WEB_URL !== 'http://localhost') {
  throw Error('Invalid origin');
}

if (auth && !authFile) {
  throw Error('Missing auth file');
}

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/' + spec.slice('tests/e2e/'.length),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: '/qa-output/artifacts',
  reporter: [
    ['list'],
    ['json', {outputFile:'/qa-output/report.json'}],
  ],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost',
    headless: true,
    ...(auth ? {storageState: authFile} : {}),
    trace: 'off',
    screenshot: 'off',
  },
});

TS_R2

chmod 644 "$OUT/qa-playwright-r2.config.ts"


test "$(docker image inspect "$QA" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$SHA"
printf '%s\n' "$QA" > "$OUT/browser-image-id.txt"
echo "=== F32.3-R2: PLAYWRIGHT PREFLIGHT ==="

mkdir "$OUT/preflight"

while IFS=$'\t' read -r ID PROFILE SPEC
do

  MODE=clean

  case "$ID" in
    002|003|012|014|016|017|028|052|054|055|056|057|058) MODE=noserver ;;
  esac

  if ! docker run --rm -i --pull=never \
    --network none \
    --cap-drop ALL \
    --security-opt no-new-privileges \
    --label "2x1.qa.run=$RUN" \
    "${PATCH_MOUNTS[@]}" \
    -e "QA_SPEC=$SPEC" \
    -e QA_WEB_URL=http://localhost \
    -e "QA_AUTH_MODE=$MODE" \
    -e "PLAYWRIGHT_AUTH_DIR=/tmp/playwright-auth/$RUN-$ID" \
    -e "PLAYWRIGHT_AUTH_FILE=/tmp/playwright-auth/$RUN-$ID/worker-0.json" \
    "$QA" bash -ec '

      cat > /app/qa-playwright-r2.config.ts

      pnpm exec playwright test \
        --config /app/qa-playwright-r2.config.ts \
        --list --reporter=list

    ' < "$OUT/qa-playwright-r2.config.ts" \
    > "$OUT/preflight/$ID.log" 2>&1

  then

    head -80 "$OUT/preflight/$ID.log"

    echo "PLAYWRIGHT_PREFLIGHT_FAIL: $SPEC"

    exit 1

  fi

  echo "PLAYWRIGHT_PREFLIGHT PASS: $SPEC"

done < "$OUT/execution-plan.tsv"

echo "F32.3-R2 PLAYWRIGHT PREFLIGHT PASS"

echo "=== F32.3.3: RED Y BASE DE DATOS AISLADAS ==="

PG_IMAGE="postgres:16-alpine@sha256:57c72fd2a128e416c7fcc499958864df5301e940bca0a56f58fddf30ffc07777"

DB_PASSWORD=$(openssl rand -hex 24)

DB_USER=e2e_qa

MARKER=${RUN//-/_}
if ((${#MARKER} > 24)); then MARKER=${MARKER: -24}; fi
test -n "$MARKER"

# Isolated internal network: no external egress, but a real interface so the
# browser reports navigator.onLine=true as it does in production. A "none"
# namespace makes Chromium report offline and disables legitimate UI actions.
NET="2x1-qa-net-$RUN"
docker network create --internal --label "2x1.qa.run=$RUN" "$NET" >/dev/null

DB=$(docker run -d \
  --pull=never \
  --network "$NET" \
  --add-host api:127.0.0.1 \
  --label "2x1.qa.run=$RUN" \
  --tmpfs /var/lib/postgresql/data:rw,size=2147483648 \
  -e "POSTGRES_USER=$DB_USER" \
  -e "POSTGRES_PASSWORD=$DB_PASSWORD" \
  -e POSTGRES_DB=postgres \
  "$PG_IMAGE" -c port=55469)

READY=false

for I in $(seq 1 60)
do
  if docker exec "$DB" pg_isready \
    -h 127.0.0.1 -p 55469 \
    -U "$DB_USER" >/dev/null 2>&1
  then
    READY=true
    break
  fi
  sleep 2
done

test "$READY" = true

test "$(docker inspect "$DB" \
  --format '{{.HostConfig.NetworkMode}}')" = "$NET"

test "$(docker network inspect "$NET" \
  --format '{{.Internal}}')" = true

test "$(docker inspect "$DB" \
  --format '{{len .HostConfig.PortBindings}}')" = 0

COMMON=(
  --network "container:$DB"
  --label "2x1.qa.run=$RUN"
  --cap-drop ALL
  --security-opt no-new-privileges
  -e NODE_ENV=test
  -e EPHEMERAL_TEST_MODE=true
  -e "EPHEMERAL_TEST_RUN_ID=$RUN"
  -e EPHEMERAL_DB_PORT=55469
  -e "COMPOSE_PROJECT_NAME=inventory-e2e-$RUN"
  -e "JWT_ACCESS_SECRET=$(openssl rand -hex 32)"
  -e "JWT_REFRESH_SECRET=$(openssl rand -hex 32)"
  -e "CRM_IDENTITY_HASH_SECRET=$(openssl rand -hex 32)"
  -e COOKIE_SECURE=false
  -e WHATSAPP_INTERNAL_ENABLED=false
  -e WHATSAPP_MODE=receive_only
  -e WHATSAPP_PROVIDER=qr_gateway
  -e WHATSAPP_QR_ENABLED=false
  -e WHATSAPP_QR_ALLOW_RECEIVE=false
  -e WHATSAPP_QR_ALLOW_REAL_SEND=false
  -e WHATSAPP_QR_RECONNECT_ENABLED=false
  -e WHATSAPP_TRANSACTIONAL_ACTIVATION=false
  -e SOFIA_WHATSAPP_OUTBOUND_HANDLER_ENABLED=false
  -e NOTIFICATION_OUTBOX_WORKER_ENABLED=false
  -e PAYMENT_WEBHOOK_RECOVERY_WORKER_ENABLED=false
  -e SOFIA_QR_PILOT_RECEIVE_ONLY=true
  -e SOFIA_QR_PILOT_REAL_SEND=false
  -e SOFIA_QR_PILOT_ALLOWLIST_ENABLED=true
  -e SOFIA_QR_PILOT_ALLOWED_PHONES=573000002301,573000002302,573000002303
  -e SOFIA_PRODUCTION_ENABLED=false
  -e SOFIA_AUTO_REPLY_ENABLED=false
  -e SOFIA_AUTO_SAFE_ENABLED=false
  -e SOFIA_AI_PROVIDER=deepseek
  -e SOFIA_AI_MODE=dry_run
  -e DEEPSEEK_ENABLED=false
  -e DELIVERY_EXTERNAL_PROVIDERS_ENABLED=false
  -e DELIVERY_EXTERNAL_SMOKE_ENABLED=false
)

credentials() {

  if [ "$1" = worker ]; then
    ADMIN_EMAIL=admin.e2e@invalid.local
    ADMIN_PASSWORD='Admin-E2E-2300!'
    CASHIER_PASSWORD='Cashier-E2E-2300!'
    INVENTORY_PASSWORD='Inventory-E2E-2300!'
    WAITER_NAME='E2E Waiter'
    WAITER_CODE=W230001
    DELIVERY_NAME='E2E Rider'
    DELIVERY_CODE=D230001
  else
    ADMIN_EMAIL=admin@2x1burger.co
    ADMIN_PASSWORD='DevAdmin12345*'
    CASHIER_PASSWORD='Cashier12345*'
    INVENTORY_PASSWORD='Inventory12345*'
    WAITER_NAME='Mesero Principal'
    WAITER_CODE=M124578
    DELIVERY_NAME='Domiciliario Principal'
    DELIVERY_CODE=D124578
  fi

  CREDS=(
    -e "ADMIN_EMAIL=$ADMIN_EMAIL"
    -e "ADMIN_PASSWORD=$ADMIN_PASSWORD"
    -e "CASHIER_PASSWORD=$CASHIER_PASSWORD"
    -e "INVENTORY_PASSWORD=$INVENTORY_PASSWORD"
    -e "WAITER_ACCESS_NAME=$WAITER_NAME"
    -e "WAITER_ACCESS_CODE=$WAITER_CODE"
    -e "DELIVERY_ACCESS_NAME=$DELIVERY_NAME"
    -e "DELIVERY_ACCESS_CODE=$DELIVERY_CODE"
    -e "EPHEMERAL_ADMIN_EMAIL=$ADMIN_EMAIL"
    -e "EPHEMERAL_ADMIN_PASSWORD=$ADMIN_PASSWORD"
    -e EPHEMERAL_CASHIER_EMAIL=cashier@2x1burgerco.local
    -e "EPHEMERAL_CASHIER_PASSWORD=$CASHIER_PASSWORD"
    -e EPHEMERAL_INVENTORY_EMAIL=inventory@2x1burgerco.local
    -e "EPHEMERAL_INVENTORY_PASSWORD=$INVENTORY_PASSWORD"
  )
}

echo "=== F32.3: CONTRATO WEB Y RED QA ==="

docker run --rm --pull=never "${COMMON[@]}" \
  -e INTERNAL_API_URL=http://api:3000 \
  --entrypoint node "$WEB" /app/web-runtime-url.mjs

docker run --rm --pull=never "${COMMON[@]}" \
  --entrypoint node "$WEB" -e '
    require("node:dns").lookup("api",(err,ip)=>{
      if(err || ip!=="127.0.0.1"){
        console.error(err || ip);
        process.exit(1);
      }
      console.log("QA_API_HOST_RESOLUTION PASS",ip);
    });
  '

RELAY=$(docker run -d --pull=never \
  --network "container:$DB" \
  --label "2x1.qa.run=$RUN" \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  "$QA" node -e '
    const net=require("node:net");

    const server=net.createServer(
      {allowHalfOpen:true},
      client=>{
        const upstream=net.createConnection({
          host:"127.0.0.1",
          port:4301,
          allowHalfOpen:true
        });

        client.on("error",()=>upstream.destroy());
        upstream.on("error",()=>client.destroy());

        client.pipe(upstream);
        upstream.pipe(client);
      }
    );

    server.on("error",error=>{
      console.error(error);
      process.exit(1);
    });

    server.listen(3000,"127.0.0.1",()=>{
      console.log("QA_RELAY_READY");
    });
  ')

READY_RELAY=false

for I in $(seq 1 20)
do
  if docker logs "$RELAY" 2>&1 |
     grep -Fxq QA_RELAY_READY
  then
    READY_RELAY=true
    break
  fi

  sleep 1
done

if [ "$READY_RELAY" != true ]
then
  docker logs "$RELAY" >&2
  exit 1
fi

test "$(docker inspect "$RELAY" --format '{{.HostConfig.NetworkMode}}')" = "container:$DB"

test "$(docker inspect "$RELAY" --format '{{len .HostConfig.PortBindings}}')" = 0

echo "QA_RELAY_READY PASS"

echo "=== F32.3.4: FIXTURES INDEPENDIENTES ==="

for PROFILE in legacy worker
do
  credentials "$PROFILE"

  TEMPLATE="inventory_${MARKER}_${PROFILE}_test"

  docker exec "$DB" createdb \
    -p 55469 -U "$DB_USER" "$TEMPLATE"

  URL="postgresql://$DB_USER:$DB_PASSWORD@127.0.0.1:55469/$TEMPLATE?schema=public"

  docker run --rm \
    "${COMMON[@]}" \
    "${CREDS[@]}" \
    -e "DATABASE_URL=$URL" \
    -e "TEST_DATABASE_URL=$URL" \
    "$QA" \
    node /app/node_modules/prisma/build/index.js \
    migrate deploy --schema prisma/schema.prisma \
    > "$OUT/$PROFILE-migrations.log" 2>&1

  COUNT=$(docker exec "$DB" \
    psql -p 55469 -U "$DB_USER" \
    -d "$TEMPLATE" -Atc \
    'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')

  test "$COUNT" = 43

  docker exec "$DB" psql -XqAt -F '|' -p 55469 -U "$DB_USER" -d "$TEMPLATE" \
    -v ON_ERROR_STOP=1 -c 'SELECT migration_name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name COLLATE "C";' \
    > "$OUT/$PROFILE-migrations-observed.tsv"
  python3 - "$SHA" "$OUT/$PROFILE-migrations-observed.tsv" <<'PY_MIGRATIONS'
import hashlib
import subprocess
import sys
from pathlib import Path
sha, observed = sys.argv[1:]
paths = subprocess.check_output(["git","ls-tree","-r","--name-only",sha,"--","prisma/migrations"], text=True).splitlines()
migration_files = sorted(path for path in paths if path.endswith("/migration.sql"))
expected = []
for path in migration_files:
    contents = subprocess.check_output(["git","show",f"{sha}:{path}"])
    expected.append(f"{Path(path).parent.name}|{hashlib.sha256(contents).hexdigest()}")
assert len(expected) == 43 and expected == Path(observed).read_text().splitlines()
print("MIGRATION_CHECKSUMS=43/43")
PY_MIGRATIONS


  docker run --rm \
    "${COMMON[@]}" \
    "${CREDS[@]}" \
    -e "DATABASE_URL=$URL" \
    -e "TEST_DATABASE_URL=$URL" \
    "$QA" \
    pnpm --dir apps/api exec tsx /app/prisma/seed.ts \
    > "$OUT/$PROFILE-seed.log" 2>&1

  if [ "$PROFILE" = worker ]; then

    docker run --rm \
      "${COMMON[@]}" \
      "${CREDS[@]}" \
      -e "DATABASE_URL=$URL" \
      -e "TEST_DATABASE_URL=$URL" \
      "$QA" \
      pnpm --dir apps/api exec tsx \
      /app/infra/testing/ephemeral-fixtures.ts \
      > "$OUT/$PROFILE-fixtures.log" 2>&1

  fi

  echo "$PROFILE FIXTURE PASS — MIGRATIONS=$COUNT"

done

jq '.manifest | .environment="test"' \
  "$RECORD" > "$OUT/test-release-manifest.json"

chmod 644 "$OUT/test-release-manifest.json"

wait_http() {
  local CONTAINER="$1"
  local URL="$2"

  for I in $(seq 1 60)
  do
    if docker exec "$CONTAINER" \
      node -e '
        fetch(process.argv[1])
          .then(r=>process.exit(r.ok?0:1))
          .catch(()=>process.exit(1))
      ' "$URL" >/dev/null 2>&1
    then
      return 0
    fi
    sleep 2
  done

  return 1
}

echo "=== F32.3.5: EJECUCION INDIVIDUAL ==="

FAILED=0
PASSED=0

while IFS=$'\t' read -r ID PROFILE SPEC
do

  CASE="$OUT/cases/$ID"

  mkdir -p "$CASE"

  echo
  echo "=== F36.8 COMMERCIAL CASE $ID $PROFILE $SPEC ==="

  credentials "$PROFILE"

  TEMPLATE="inventory_${MARKER}_${PROFILE}_test"

  DATABASE="inventory_${MARKER}_${ID}_test"

  docker exec "$DB" createdb \
    -p 55469 -U "$DB_USER" \
    --template="$TEMPLATE" "$DATABASE"

  URL="postgresql://$DB_USER:$DB_PASSWORD@127.0.0.1:55469/$DATABASE?schema=public"

  WEB_PORT=80
  BASE_URL=http://localhost

  AUTH_MODE=clean

  case "$ID" in
    002|003|012|014|016|017|028|052|054|055|056|057|058)
      AUTH_MODE=noserver
      ;;
  esac

  echo "QA_AUTH_MODE=$AUTH_MODE" | tee "$CASE/auth-mode.txt"

  API_C=$(docker run -d --pull=never \
    "${COMMON[@]}" "${CREDS[@]}" \
    -e PORT=4301 \
    -e "DATABASE_URL=$URL" \
    -e "TEST_DATABASE_URL=$URL" \
    -e "APP_URL=$BASE_URL" \
    -e "CORS_ORIGIN=$BASE_URL" \
    -e "PUBLIC_PAYMENTS_BASE_URL=$BASE_URL/pagos" \
    -e RELEASE_MANIFEST_PATH=/app/release-manifest.json \
    -e "RELEASE_ARTIFACT_DIGEST=$API" \
    "$API")

  WEB_C=$(docker run -d --pull=never \
    "${COMMON[@]}" \
    -e "PORT=$WEB_PORT" \
    -e HOSTNAME=0.0.0.0 \
    -e INTERNAL_API_URL=http://api:3000 \
    -e NEXT_PUBLIC_API_URL=/api \
    -e RELEASE_MANIFEST_PATH=/app/release-manifest.json \
    -e "RELEASE_ARTIFACT_DIGEST=$WEB" \
    "$WEB")

  if ! wait_http "$API_C" \
      http://127.0.0.1:4301/health/ready ||
     ! wait_http "$WEB_C" "$BASE_URL/login"
  then

    docker logs "$API_C" > "$CASE/api.log" 2>&1
    docker logs "$WEB_C" > "$CASE/web.log" 2>&1

    echo "INFRASTRUCTURE BLOCKED: $SPEC"

    tail -60 "$CASE/api.log"
    tail -60 "$CASE/web.log"

    exit 1

  fi

  docker exec "$API_C" node -e '
    fetch("http://127.0.0.1:4301/version")
      .then(r=>r.json())
      .then(v=>{if(v.commitSha!==process.argv[1])process.exit(1)})
      .catch(()=>process.exit(1))
  ' "$RUNTIME_SHA"

  docker exec "$WEB_C" node -e '
    fetch(process.argv[1]+"/version")
      .then(r=>r.json())
      .then(v=>{if(v.commitSha!==process.argv[2])process.exit(1)})
      .catch(()=>process.exit(1))
  ' "$BASE_URL" "$RUNTIME_SHA"

  if ! docker exec "$WEB_C" node -e '
    (async()=>{
      for(const url of [
        "http://api:3000/version",
        process.argv[1]+"/api/version"
      ]){
        const r=await fetch(url,{
          redirect:"error",
          signal:AbortSignal.timeout(15000)
        });

        if(!r.ok){
          throw Error(url+" HTTP "+r.status);
        }

        const v=await r.json();

        if(v.commitSha!==process.argv[2]){
          throw Error("API identity mismatch: "+url);
        }
      }

      console.log("F32.3-WEB-API-PROXY PASS");

    })().catch(error=>{
      console.error(error);
      process.exit(1);
    });
  ' "$BASE_URL" "$RUNTIME_SHA"
  then

    docker logs "$API_C" > "$CASE/api.log" 2>&1
    docker logs "$WEB_C" > "$CASE/web.log" 2>&1
    docker logs "$RELAY" > "$CASE/relay.log" 2>&1

    echo "WEB_API_PROXY_BLOCKED: $SPEC"

    exit 1
  fi

  TEST_C=$(docker create \
    "${COMMON[@]}" "${CREDS[@]}" "${PATCH_MOUNTS[@]}" \
    --shm-size=1g \
    -e "DATABASE_URL=$URL" \
    -e "TEST_DATABASE_URL=$URL" \
    -e "QA_SPEC=$SPEC" \
    -e "QA_AUTH_MODE=$AUTH_MODE" \
    -e "PLAYWRIGHT_AUTH_FILE=/tmp/playwright-auth/$RUN-$ID/worker-0.json" \
    -e "QA_WEB_URL=$BASE_URL" \
    -e "EPHEMERAL_WEB_BASE_URL=$BASE_URL" \
    -e EPHEMERAL_API_BASE_URL=http://127.0.0.1:4301 \
    -e API_BASE_URL=http://127.0.0.1:4301 \
    -e "WEB_BASE_URL=$BASE_URL" \
    -e "PLAYWRIGHT_AUTH_DIR=/tmp/playwright-auth/$RUN-$ID" \
    -e "PLAYWRIGHT_AUTH_RUN_ID=$RUN-$ID" \
    "$QA" \
    bash -ec '

      if [ "$QA_AUTH_MODE" = noserver ]
      then

        pnpm exec playwright test \
          --config tests/e2e/playwright.noserver.config.ts \
          --project=setup \
          --reporter=list \
          --output=/qa-output/setup-artifacts

        test -s "$PLAYWRIGHT_AUTH_FILE"

        echo "QA_AUTH_SETUP PASS"

      fi

      exec pnpm exec playwright test \
        --config /app/qa-playwright-r2.config.ts

    ')

  docker cp "$OUT/qa-playwright-r2.config.ts" \
    "$TEST_C:/app/qa-playwright-r2.config.ts"

  if [ "$ID" = 006 ]
  then

    docker cp "$WEB_C:/app/apps/web/.next" - | \
      docker cp - "$TEST_C:/app/apps/web"

    echo "QA_CERTIFIED_WEB_ARTIFACT_COPIED"

  fi

  RC=0

  docker start -a "$TEST_C" \
    > "$CASE/playwright.log" 2>&1 || RC=$?

  printf '%s\n' "$RC" > "$CASE/exit-code"

  docker cp \
    "$TEST_C:/qa-output/." "$CASE/" || true

  docker logs "$API_C" > "$CASE/api.log" 2>&1
  docker logs "$WEB_C" > "$CASE/web.log" 2>&1

  docker exec -i "$DB" psql -XqAt -F '|' -p 55469 -U "$DB_USER" -d "$DATABASE" \
    -v ON_ERROR_STOP=1 <<'SQL_METADATA' > "$CASE/db-snapshot.txt"
BEGIN READ ONLY;
SELECT type,status,("servedAt" IS NOT NULL),count(*) FROM order_tickets GROUP BY 1,2,3 ORDER BY 1,2,3;
SELECT action,event_timestamp,request_id FROM audit_logs WHERE action='REFRESH_TOKEN_REUSE_DETECTED' ORDER BY event_timestamp;
COMMIT;
SQL_METADATA

  docker rm -f -v \
    "$TEST_C" "$WEB_C" "$API_C" >/dev/null

  docker exec "$DB" dropdb \
    -p 55469 -U "$DB_USER" "$DATABASE"

  if [ "$RC" -eq 0 ] &&
     [ -s "$CASE/report.json" ] &&
     jq -e '
       .stats.expected>0 and
       .stats.unexpected==0 and
       .stats.skipped==0 and
       .stats.flaky==0
     ' "$CASE/report.json" >/dev/null
  then

    PASSED=$((PASSED+1))

    printf '%s\tPASS\t%s\n' "$ID" "$SPEC" \
      | tee -a "$OUT/results.tsv"

  else

    FAILED=$((FAILED+1))

    printf '%s\tFAIL\t%s\n' "$ID" "$SPEC" \
      | tee -a "$OUT/results.tsv"

    head -30 "$CASE/playwright.log"
    tail -60 "$CASE/playwright.log"

  fi

done < "$OUT/execution-plan.tsv"

echo "=== F32.3.6: COBERTURA CONSOLIDADA ==="

python3 - "$OUT" <<'PY'
import sys
import json
from pathlib import Path

root = Path(sys.argv[1])
plan = json.loads((root/"execution-plan.json").read_text())

summary = {
    "filesExpected":len(plan),
    "filesPassed":0,
    "filesFailed":0,
    "filesMissing":0,
    "testsPassed":0,
    "testsFailed":0,
    "testsSkipped":0,
    "testsFlaky":0,
}

details = []

for row in plan:
    case = root/"cases"/row["id"]
    report = case/"report.json"
    exit_file = case/"exit-code"

    entry = dict(row)

    if not report.is_file() or not exit_file.is_file():
        summary["filesMissing"] += 1
        entry["status"] = "MISSING_REPORT"
        details.append(entry)
        continue

    data = json.loads(report.read_text())
    stats = data["stats"]

    rc = int(exit_file.read_text().strip())

    valid = (
        rc == 0
        and stats["expected"] > 0
        and stats["unexpected"] == 0
        and stats["skipped"] == 0
        and stats["flaky"] == 0
    )

    summary["filesPassed" if valid else "filesFailed"] += 1
    summary["testsPassed"] += stats["expected"]
    summary["testsFailed"] += stats["unexpected"]
    summary["testsSkipped"] += stats["skipped"]
    summary["testsFlaky"] += stats["flaky"]

    entry["status"] = "PASS" if valid else "FAIL"
    entry["stats"] = stats
    details.append(entry)

summary["status"] = (
    "PASS"
    if summary["filesPassed"] == len(plan)
    and summary["filesFailed"] == 0
    and summary["filesMissing"] == 0
    and summary["testsPassed"] == 121
    else "FAIL"
)

(root/"e2e-summary.json").write_text(
    json.dumps(summary,indent=2)+"\n"
)

(root/"e2e-details.json").write_text(
    json.dumps(details,indent=2)+"\n"
)

print(json.dumps(summary,indent=2))

print("=== ARCHIVOS PENDIENTES DE RESOLUCION ===")

for entry in details:
    if entry["status"] != "PASS":
        print(entry["status"],entry["file"])
PY

test "$(git rev-parse "$SHA^{commit}")" = "$SHA"
test -z "$(git status --porcelain)"

echo "FILES_PASSED=$PASSED"
echo "FILES_FAILED=$FAILED"

echo "PRODUCCION: SIN MODIFICACIONES"
echo "GITHUB ACTIONS: NO UTILIZADO"

test "$FAILED" -eq 0
test "$PASSED" -eq 45

jq -e '.status=="PASS"' "$OUT/e2e-summary.json"

(cd "$CONTEXT"; sha256sum -c "$OUT/repair-inputs.sha256")
COMPLETE=true
echo "FULL COMMERCIAL 45-FILE CERTIFICATION: TEST SOURCE == RUNTIME SOURCE == $RUNTIME_SHA"
echo "FULL COMMERCIAL 45-FILE CERTIFICATION GATE: GO"
