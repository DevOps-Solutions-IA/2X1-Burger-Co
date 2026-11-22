#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

PHONE=""
OUTPUT="${HOME}/.local/share/2x1-owner-transactional/context.json"
RELEASE_SHA="$(git rev-parse HEAD)"
RELEASE_DIGEST=""
EPOCH="epoch-$(date -u +%Y%m%d-%H%M%S)"
JOURNAL_HASH=""
USAGES='["invoice"]'
MAX_MESSAGES=1
PG_CONTAINER="${PG_CONTAINER:-2x1-local-integrated-postgres-1}"
PG_USER="${PG_USER:-inventory_local_admin}"
PG_DB="${PG_DB:-inventory_local_integrated_test}"

usage() {
  cat <<'EOF'
Uso:
  whatsapp-transactional-resolve-context.sh --phone <telefono> --release-digest <sha256:...> --journal-hash <64hex> [opciones]

Obligatorios:
  --phone            Telefono controlado (con o sin +57; se normaliza)
  --release-digest   Digest de la imagen API (sha256:...)
  --journal-hash     Hash del journal calculado dentro del contenedor

Opcionales:
  --output           Ruta del context.json (default: ~/.local/share/2x1-owner-transactional/context.json)
  --release-sha      Commit (default: git rev-parse HEAD)
  --epoch            Epoch (default: epoch-<UTC timestamp>)
  --usages           JSON array (default: ["invoice"])
  --max-messages     Entero 1 o 2 (default: 1)
  --pg-container     Contenedor PostgreSQL (default: 2x1-local-integrated-postgres-1)
  --pg-user          Usuario PostgreSQL (default: inventory_local_admin)
  --pg-db            Base PostgreSQL (default: inventory_local_integrated_test)
EOF
}

normalize_phone() {
  local raw="$1"
  local digits="${raw//[^0-9]/}"
  if [[ "$digits" =~ ^3[0-9]{9}$ ]]; then
    printf '+57%s' "$digits"
  elif [[ "$digits" =~ ^573[0-9]{9}$ ]]; then
    printf '+%s' "$digits"
  else
    printf '%s' "$raw"
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --phone) PHONE="$2"; shift 2 ;;
    --output) OUTPUT="$2"; shift 2 ;;
    --release-sha) RELEASE_SHA="$2"; shift 2 ;;
    --release-digest) RELEASE_DIGEST="$2"; shift 2 ;;
    --epoch) EPOCH="$2"; shift 2 ;;
    --journal-hash) JOURNAL_HASH="$2"; shift 2 ;;
    --usages) USAGES="$2"; shift 2 ;;
    --max-messages) MAX_MESSAGES="$2"; shift 2 ;;
    --pg-container) PG_CONTAINER="$2"; shift 2 ;;
    --pg-user) PG_USER="$2"; shift 2 ;;
    --pg-db) PG_DB="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Argumento desconocido: $1" >&2; usage; exit 2 ;;
  esac
done

[[ -n "$PHONE" ]] || { echo "Falta --phone" >&2; exit 2; }
[[ -n "$RELEASE_DIGEST" ]] || { echo "Falta --release-digest" >&2; exit 2; }
[[ -n "$JOURNAL_HASH" ]] || { echo "Falta --journal-hash" >&2; exit 2; }
[[ "$MAX_MESSAGES" =~ ^[12]$ ]] || { echo "--max-messages debe ser 1 o 2" >&2; exit 2; }

PHONE="$(normalize_phone "$PHONE")"

psql_value() {
  docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -tAc "$1" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'
}

ACCOUNT_ID="$(psql_value "select id from whatsapp_provider_accounts where status='VERIFIED_RECEIVE_ONLY' order by id limit 1;")"
[[ -n "$ACCOUNT_ID" ]] || { echo "No hay cuenta VERIFIED_RECEIVE_ONLY en la base" >&2; exit 1; }

CONVERSATION_PHONE="$(psql_value "select phone from whatsapp_conversations where phone='${PHONE}' limit 1;")"
[[ -n "$CONVERSATION_PHONE" ]] || { echo "No hay conversacion para el telefono indicado" >&2; exit 1; }

RECIPIENT_HASH="$(node -e 'const c=require("crypto");process.stdout.write(c.createHash("sha256").update(process.argv[1]).digest("hex"))' "$CONVERSATION_PHONE")"

umask 077
cat > "$OUTPUT" <<JSON
{
  "releaseSha": "${RELEASE_SHA}",
  "releaseDigest": "${RELEASE_DIGEST}",
  "epoch": "${EPOCH}",
  "accountId": "${ACCOUNT_ID}",
  "recipientIdentityHash": "${RECIPIENT_HASH}",
  "usages": ${USAGES},
  "maxMessages": ${MAX_MESSAGES},
  "journalIdentityHash": "${JOURNAL_HASH}"
}
JSON
chmod 600 "$OUTPUT"

echo "accountId=${ACCOUNT_ID}"
echo "recipientIdentityHash=${RECIPIENT_HASH}"
echo "context=${OUTPUT}"
