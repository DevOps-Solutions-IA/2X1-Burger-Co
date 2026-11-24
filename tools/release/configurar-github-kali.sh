#!/usr/bin/env bash
# Kali Linux: wrapper seguro para las variables y secretos del entorno staging.
# Nunca solicita claves en argumentos ni crea archivos de secretos.
set -Eeuo pipefail
umask 077

if [[ "$(uname -s)" != "Linux" ]]; then
  printf '%s\n' 'ERROR: este script está destinado a Kali Linux.' >&2
  exit 2
fi

case "${1:-}" in
  --check|--apply|--verify|--help)
    if (( $# != 1 )); then
      printf '%s\n' 'Uso: bash tools/release/configurar-github-kali.sh --check|--apply|--verify|--help' >&2
      exit 2
    fi
    ;;
  *)
    printf '%s\n' 'Uso: bash tools/release/configurar-github-kali.sh --check|--apply|--verify|--help' >&2
    exit 2
    ;;
esac

for binary in node gh ssh-keygen git; do
  if ! command -v "$binary" >/dev/null 2>&1; then
    printf 'ERROR: falta la herramienta %s. Instálala antes de continuar.\n' "$binary" >&2
    exit 2
  fi
done

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
export GH_PAGER=cat GIT_TERMINAL_PROMPT=0
exec node "$script_dir/configure-staging-github.mjs" "$1"
