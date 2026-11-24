import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  localCanarySigningBytes, parseLocalCanaryGrantPayload, verifyLocalCanaryGrant,
  type LocalCanaryGrantContext,
} from '../../apps/api/src/modules/sofia/whatsapp/local-canary/local-canary-grant';

export const LOCAL_CANARY_TEST_BODIES = Object.freeze({
  PICKUP_READY_TEST: '*2X1 Burger Co.* 🍔\n\n*PRUEBA CONTROLADA · NO ES UN PEDIDO REAL*\nTu pedido de prueba está listo para recoger. 📦',
  DELIVERY_DISPATCHED_TEST: '*2X1 Burger Co.* 🍔\n\n*PRUEBA CONTROLADA · NO ES UN PEDIDO REAL*\nTu pedido de prueba va en camino. 🛵',
});

export function prepareLocalCanaryRequest(context: LocalCanaryGrantContext, now = new Date()) {
  const payload = parseLocalCanaryGrantPayload({ ...context, version: 1, kind: 'LOCAL_WHATSAPP_CANARY',
    grantId: randomUUID(), issuedAt: now.toISOString(), notBefore: now.toISOString(),
    expiresAt: new Date(now.getTime() + 900_000).toISOString(), maxMessages: 2,
    templates: Object.entries(LOCAL_CANARY_TEST_BODIES).map(([id, body]) => ({ id,
      bodyHash: createHash('sha256').update(body, 'utf8').digest('hex') })),
  });
  return { payload, signingBytes: localCanarySigningBytes(payload) };
}

function protectedFile(filename: string): Buffer {
  if (!isAbsolute(filename)) throw new Error('CANARY_ABSOLUTE_PATH_REQUIRED');
  const file = resolve(filename);
  if (realpathSync(file) !== file) throw new Error('CANARY_SYMLINK_FORBIDDEN');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 32_768 || (info.mode & 0o077) !== 0
      || (process.getuid && info.uid !== process.getuid())) throw new Error('CANARY_PROTECTED_FILE_REQUIRED');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function required(values: Record<string, string | boolean | undefined>, key: string) {
  const value = values[key];
  if (typeof value !== 'string' || !value) throw new Error('CANARY_ARGUMENT_REQUIRED');
  return value;
}

export function runLocalCanaryGrantTool(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    help: { type: 'boolean' }, context: { type: 'string' }, output: { type: 'string' },
    request: { type: 'string' }, signature: { type: 'string' },
    'owner-public-key': { type: 'string' }, fingerprint: { type: 'string' },
  } });
  if (values.help) return { status: 'OFFLINE_ONLY', runtimeActivated: false,
    usage: ['prepare --context /external/context.json --output /external/new-request-directory',
      'verify --context /external/context.json --request /external/request.json --signature /external/signature.bin --owner-public-key /external/owner-public.pem --fingerprint SHA256'],
  };
  const context = JSON.parse(protectedFile(required(values, 'context')).toString('utf8')) as LocalCanaryGrantContext;
  if (positionals.length !== 1) throw new Error('CANARY_COMMAND_REQUIRED');
  if (positionals[0] === 'prepare') {
    const request = prepareLocalCanaryRequest(context);
    const directory = required(values, 'output');
    if (!isAbsolute(directory) || realpathSync(dirname(directory)) !== dirname(directory)
      || (statSync(dirname(directory)).mode & 0o022) !== 0) throw new Error('CANARY_PRIVATE_DIRECTORY_REQUIRED');
    const repository = resolve(__dirname, '../..');
    if (resolve(directory) === repository || resolve(directory).startsWith(repository + '/')) throw new Error('CANARY_EXTERNAL_DIRECTORY_REQUIRED');
    mkdirSync(directory, { mode: 0o700 });
    const requestPath = resolve(directory, 'request.json');
    const signingBytesPath = resolve(directory, 'request.signing.bin');
    writeFileSync(requestPath, JSON.stringify(request.payload, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    writeFileSync(signingBytesPath, request.signingBytes, { flag: 'wx', mode: 0o600 });
    return { status: 'UNSIGNED_NOT_AUTHORIZED', runtimeActivated: false, requestPath, signingBytesPath,
      expiresAt: request.payload.expiresAt };
  }
  if (positionals[0] !== 'verify') throw new Error('CANARY_COMMAND_UNSUPPORTED');
  const payload = JSON.parse(protectedFile(required(values, 'request')).toString('utf8'));
  const signature = protectedFile(required(values, 'signature'));
  if (signature.length !== 64) throw new Error('CANARY_SIGNATURE_INVALID');
  const publicKeyPem = protectedFile(required(values, 'owner-public-key')).toString('utf8');
  const grant = verifyLocalCanaryGrant({ payload, signature: signature.toString('base64') },
    { publicKeyPem, fingerprintSha256: required(values, 'fingerprint') }, context, new Date());
  return { status: 'SIGNATURE_VALID_ONLY', runtimeActivated: false, maxMessages: grant.payload.maxMessages,
    expiresAt: grant.payload.expiresAt };
}

if (require.main === module) {
  try { console.log(JSON.stringify(runLocalCanaryGrantTool(process.argv.slice(2)))); }
  catch { console.error('CANARY_OFFLINE_VALIDATION_FAILED: revisa argumentos, permisos, firma y vigencia; no se activo nada.'); process.exitCode = 1; }
}
