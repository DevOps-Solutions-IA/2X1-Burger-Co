#!/usr/bin/env bash
set -euo pipefail

# The owner runs this interactively. Agents/CI must never create the real owner key.
if [[ ! -t 0 || ! -t 1 || ! -t 2 || -n "${CI:-}" ]]; then
  printf '%s\n' 'OWNER_TTY_REQUIRED: ejecuta este comando personalmente en una terminal local.' >&2
  exit 1
fi
if [[ $# -gt 1 ]]; then
  printf '%s\n' 'Uso: bash infra/scripts/whatsapp-transactional-owner-key.sh [directorio-externo]' >&2
  exit 1
fi
command -v openssl >/dev/null
command -v realpath >/dev/null
root="$(git -C "$(dirname "$0")/../.." rev-parse --show-toplevel)"
directory="$(realpath -m "${1:-${HOME}/.local/share/2x1-owner-transactional}")"
case "$directory/" in
  "$root/"*|/tmp/*|/var/tmp/*)
    printf '%s\n' 'OWNER_KEY_LOCATION_UNSAFE: utiliza un directorio privado fuera del repositorio y de /tmp.' >&2
    exit 1
    ;;
esac
if [[ -e "$directory" || -L "$directory" ]]; then
  printf '%s\n' 'OWNER_KEY_DIRECTORY_EXISTS: no se sobrescribira ninguna clave o archivo existente.' >&2
  exit 1
fi
umask 077
mkdir -m 700 -- "$directory"
printf '%s\n' 'Crearás una clave exclusiva de aprobación transaccional, cifrada con una contraseña que solo tú debes conocer.'
printf '%s\n' 'Escribe la contraseña únicamente en las solicitudes de OpenSSL. No la compartas por chat.'
openssl genpkey -algorithm ED25519 -aes-256-cbc -out "$directory/owner-private.encrypted.pem"
openssl pkey -in "$directory/owner-private.encrypted.pem" -pubout -out "$directory/owner-public.pem"
openssl pkey -pubin -in "$directory/owner-public.pem" -outform DER | openssl dgst -sha256 -r > "$directory/owner-public.sha256"
printf '\n%s\n' 'Clave creada. Esto NO activa WhatsApp ni inicia la ventana de pruebas.'
printf 'Publica: %s\n' "$directory/owner-public.pem"
printf 'Fingerprint publico: '
cut -d ' ' -f 1 "$directory/owner-public.sha256"
printf '%s\n' 'Conserva la clave privada cifrada y su contraseña fuera de Git y del contenedor API.'
