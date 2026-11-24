#!/usr/bin/env node
// Guided GitHub Actions setup: no secret values in argv, logs, or repo files.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, lstatSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

export const REPOSITORY = 'DevOps-Solutions-IA/2X1-Burger-Co';
export const ENVIRONMENT = 'staging';
export const VARIABLES = Object.freeze([
  'STAGING_API_IMAGE_REPOSITORY', 'STAGING_WEB_IMAGE_REPOSITORY',
  'STAGING_HOST', 'STAGING_USER', 'STAGING_PATH', 'STAGING_PROTECTED_CONFIG_PATH',
  'STAGING_COSIGN_CERTIFICATE_IDENTITY', 'STAGING_COSIGN_OIDC_ISSUER',
  'STAGING_EXPECTED_BUILDER_ID', 'STAGING_EXPECTED_SOURCE_REPOSITORY',
  'STAGING_BACKUP_GPG_RECIPIENT', 'STAGING_BACKUP_GPG_SIGNING_FINGERPRINT',
  'STAGING_BACKUP_GNUPGHOME', 'STAGING_BACKUP_DATABASE_IDENTITY_HASH',
]);
export const SECRETS = Object.freeze(['STAGING_SSH_KEY', 'STAGING_SSH_KNOWN_HOSTS']);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const imageRepository = /^[a-z0-9]+([._-][a-z0-9]+)*(:[0-9]+)?(\/[a-z0-9]+([._-][a-z0-9]+)*)+$/;
const filesystemPath = value => /^\/[A-Za-z0-9._/-]+$/.test(value) && !value.includes('..');

export function validateVariable(name, value) {
  if (!VARIABLES.includes(name) || typeof value !== 'string' || value.length === 0 ||
      value.trim() !== value || /[\r\n\0]/.test(value)) return false;
  switch (name) {
    case 'STAGING_HOST': return /^[A-Za-z0-9.-]+$/.test(value) && !value.startsWith('-');
    case 'STAGING_USER': return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value);
    case 'STAGING_PATH': case 'STAGING_PROTECTED_CONFIG_PATH':
    case 'STAGING_BACKUP_GNUPGHOME': return filesystemPath(value);
    case 'STAGING_BACKUP_GPG_RECIPIENT':
    case 'STAGING_BACKUP_GPG_SIGNING_FINGERPRINT': return /^[A-F0-9]{40}$/.test(value);
    case 'STAGING_BACKUP_DATABASE_IDENTITY_HASH': return /^sha256:[a-f0-9]{64}$/.test(value);
    case 'STAGING_COSIGN_CERTIFICATE_IDENTITY':
      return /^https:\/\/github\.com\/[A-Za-z0-9._/-]+@refs\/heads\/main$/.test(value);
    case 'STAGING_COSIGN_OIDC_ISSUER':
      return value === 'https://token.actions.githubusercontent.com';
    case 'STAGING_EXPECTED_SOURCE_REPOSITORY':
      return value === 'https://github.com/' + REPOSITORY;
    case 'STAGING_EXPECTED_BUILDER_ID':
      return /^[A-Za-z0-9:/@._+-]{3,512}$/.test(value);
    case 'STAGING_API_IMAGE_REPOSITORY':
    case 'STAGING_WEB_IMAGE_REPOSITORY': return imageRepository.test(value);
    default: return false;
  }
}
export function missingNames(existingVariables, existingSecrets) {
  const vars = new Set(existingVariables), sec = new Set(existingSecrets);
  return {
    variables: VARIABLES.filter(name => !vars.has(name)),
    secrets: SECRETS.filter(name => !sec.has(name)),
  };
}
export function confirmedInSpanish(input, expected) {
  // Case-insensitive, accent-insensitive, but NEVER broadens the answer to a
  // generic acceptance. Explicit confirmations remain exact words only.
  const normalized = value => typeof value === 'string'
    ? value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleUpperCase('es') : '';
  return normalized(input) === normalized(expected);
}

export function parseArgs(args) {
  if (args.length === 1 && args[0] === '--help') return 'help';
  if (args.length === 1 && ['--check', '--apply', '--verify'].includes(args[0])) return args[0].slice(2);
  throw new Error('Usa --check, --apply o --verify. Consulta --help.');
}
export function isOutsideRepo(file, repoRoot = root) {
  const dest = realpathSync(resolve(file));
  const repo = realpathSync(resolve(repoRoot));
  const rel = relative(repo, dest);
  return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
}
export function validatePrivateKeyContent(content) {
  if (!Buffer.isBuffer(content) || content.length < 80 || content.length > 32_768) return false;
  const text = content.toString('utf8');
  return text.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----\n') &&
    /-----END OPENSSH PRIVATE KEY-----\s*$/.test(text);
}
export function validateKnownHostsContent(content) {
  if (!Buffer.isBuffer(content) || content.length < 60 || content.length > 262_144) return false;
  return content.toString('utf8').split(/\r?\n/).some(line =>
    /^[^\s#]+[ \t]+(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-[A-Za-z0-9-]+)[ \t]+[A-Za-z0-9+/=]+(?:[ \t]+.*)?$/.test(line));
}
function gh(args, input) {
  const run = spawnSync('gh', args, {
    encoding: 'utf8', input, windowsHide: true, maxBuffer: 1024 * 1024, timeout: 45_000,
    env: { ...process.env, GH_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' },
  });
  // Never print gh stderr: secrets may be in upstream failure diagnostics.
  if (run.error || run.status !== 0) throw new Error('GitHub CLI rechazó una operación. Comprueba permisos y gh auth status.');
  return run.stdout;
}
function api(path) {
  try { return JSON.parse(gh(['api', path])); }
  catch { throw new Error('No se pudo consultar GitHub. No se realizarán más cambios.'); }
}
function inventory() {
  const path = 'repos/' + REPOSITORY + '/environments/' + ENVIRONMENT;
  const env = api(path);
  if (env.name !== ENVIRONMENT) throw new Error('El entorno esperado no existe: staging.');
  const v = api(path + '/variables?per_page=100');
  const s = api(path + '/secrets?per_page=100');
  if (!Array.isArray(v.variables) || !Array.isArray(s.secrets) ||
      v.total_count !== v.variables.length || s.total_count !== s.secrets.length) {
    throw new Error('Inventario incompleto: no se admite sobrescritura accidental.');
  }
  return { variables: new Set(v.variables.map(x => x.name)), secrets: new Set(s.secrets.map(x => x.name)) };
}
function report(plan) {
  console.log('Repositorio: ' + REPOSITORY + ' | entorno: ' + ENVIRONMENT);
  console.log('Variables pendientes (' + plan.variables.length + '): ' + (plan.variables.join(', ') || 'ninguna'));
  console.log('Secretos pendientes (' + plan.secrets.length + '): ' + (plan.secrets.join(', ') || 'ninguno'));
}
function verifiedLocalFile(value) {
  const file = resolve(value.trim().replace(/^["']|["']$/g, ''));
  const st = lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || !isOutsideRepo(file)) {
    throw new Error('El archivo debe estar fuera del repositorio y no ser un enlace.');
  }
  const gitRoot = spawnSync('git', ['-C', dirname(file), 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 4096,
  });
  if (gitRoot.error) throw new Error('No fue posible verificar el aislamiento del archivo SSH.');
  if (gitRoot.status === 0) throw new Error('Rechazado: el archivo está dentro de un repositorio Git.');
  if (process.platform !== 'win32' && (statSync(file).mode & 0o077)) {
    throw new Error('Protege primero el archivo con chmod 600.');
  }
  return file;
}
function checkSshKey(file, bytes) {
  if (!validatePrivateKeyContent(bytes)) throw new Error('Formato de clave OpenSSH privada inválido.');
  const result = spawnSync('ssh-keygen', ['-y', '-P', '', '-f', file],
    { encoding: 'utf8', windowsHide: true, timeout: 12_000, maxBuffer: 32_768 });
  if (result.status !== 0) throw new Error('Clave inválida o con contraseña: el despliegue no podría usarla.');
}
function checkKnownHosts(file, bytes, host) {
  if (!validateKnownHostsContent(bytes)) throw new Error('Archivo known_hosts inválido.');
  const result = spawnSync('ssh-keygen', ['-F', host, '-f', file],
    { encoding: 'utf8', windowsHide: true, timeout: 12_000, maxBuffer: 32_768 });
  if (result.status !== 0) throw new Error('known_hosts no corresponde al STAGING_HOST configurado.');
  const fingerprint = spawnSync('ssh-keygen', ['-l', '-f', file], {
    encoding: 'utf8', windowsHide: true, timeout: 12_000, maxBuffer: 32_768,
  });
  if (fingerprint.status !== 0) throw new Error('known_hosts contiene una clave SSH inválida.');
}
function writeEntry(name, type, value) {
  // The actual value is carried by stdin, NEVER by argv, a dotenv file or a command string.
  gh([type, 'set', name, '--repo', REPOSITORY, '--env', ENVIRONMENT], value);
  console.log('GitHub confirmó ' + type + ': ' + name);
}
async function apply() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Abre una terminal interactiva Bash en Kali Linux para --apply.');
  }
  const io = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const initial = inventory();
    const plan = missingNames(initial.variables, initial.secrets);
    report(plan);
    if (!plan.variables.length && !plan.secrets.length) return console.log('Listo: no se modificó ningún valor.');
    console.log('No se solicitará pegar ninguna clave privada; solo rutas de archivos protegidos.');
    if (!confirmedInSpanish(await io.question('Escribe si para configurar SOLO los nombres faltantes: '), 'si')) {
      throw new Error('Cancelado.');
    }
    for (const name of plan.variables) {
      let value = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        value = await io.question('Valor no secreto de ' + name + ': ');
        if (validateVariable(name, value)) break;
        console.log('Formato rechazado por el contrato del workflow.');
      }
      if (!validateVariable(name, value)) throw new Error('No se permiten valores inventados o incorrectos.');
      if (inventory().variables.has(name)) throw new Error('Otra sesión ya configuró ' + name + '; no sobrescribir.');
      writeEntry(name, 'variable', value);
    }
    if (plan.secrets.length) {
      const host = gh(['variable', 'get', 'STAGING_HOST', '--repo', REPOSITORY, '--env', ENVIRONMENT]).trim();
      if (!validateVariable('STAGING_HOST', host)) throw new Error('STAGING_HOST no es válido.');
      for (const name of plan.secrets) {
        const file = verifiedLocalFile(await io.question('Ruta LOCAL del archivo de ' + name + ': '));
        const bytes = readFileSync(file);
        try {
          if (name === 'STAGING_SSH_KEY') checkSshKey(file, bytes);
          else {
            checkKnownHosts(file, bytes, host);
            const confirmation = await io.question('¿Huella SSH verificada por canal confiable? Escribe VERIFICADA: ');
            if (!confirmedInSpanish(confirmation, 'verificada')) throw new Error('Host no verificado, operación abortada.');
          }
          if (inventory().secrets.has(name)) throw new Error('Otra sesión ya creó ' + name + '; no sobrescribir.');
          writeEntry(name, 'secret', bytes);
        } finally { bytes.fill(0); }
      }
    }
    const missing = missingNames(...Object.values(inventory()));
    report(missing);
    if (missing.variables.length || missing.secrets.length) throw new Error('NO-GO: inventario incompleto.');
    console.log('PASS: nombres presentes en staging. No equivale a desplegar ni validar el servidor.');
  } finally { io.close(); }
}
async function main() {
  const mode = parseArgs(process.argv.slice(2));
  if (mode === 'help') {
    console.log('Kali Linux (Bash) con Node.js, gh y ssh-keygen:');
    console.log('  bash tools/release/configurar-github-kali.sh --check');
    console.log('  bash tools/release/configurar-github-kali.sh --apply');
    console.log('  bash tools/release/configurar-github-kali.sh --verify');
    console.log('Ejecuta gh auth login. No pegues claves privadas: usa archivos fuera del repositorio.');
    return;
  }
  if (mode === 'apply') return apply();
  const found = inventory();
  const pending = missingNames(found.variables, found.secrets);
  report(pending);
  if (mode === 'verify') {
    if (pending.variables.length || pending.secrets.length) throw new Error('NO-GO: faltan entradas.');
    console.log('PASS: todos los nombres existen. La validez del servidor y claves se verifica por separado.');
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('ERROR: ' + String(err?.message ?? 'operación rechazada'));
    process.exitCode = 1;
  });
}
