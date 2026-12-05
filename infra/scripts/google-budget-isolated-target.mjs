// Offline operator-only target verifier. No network traffic or ledger writes here.
const hex = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40}$/;
const image = /^sha256:[a-f0-9]{64}$/;
const dbName = /^2x1-f41-auditfix-[a-z0-9]+-db$/;
const apiName = /^2x1-f41-3355-[a-f0-9]+-api$/;
const networkName = /^2x1-f41-auditfix-[a-z0-9]+-net$/;
const ipv4 = /^(?:10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const fail = () => { throw new Error('GOOGLE_BUDGET_ISOLATED_TARGET_MISMATCH'); };

export function verifyIsolatedTarget(target, api, db, network) {
  if (!target || Object.keys(target).sort().join(',') !==
    'apiId,apiImage,dbId,dbImage,networkId,releaseSha' ||
    !hex.test(target.apiId) || !hex.test(target.dbId) || !hex.test(target.networkId) ||
    !image.test(target.apiImage) || !image.test(target.dbImage) ||
    !revision.test(target.releaseSha)) fail();
  const an = api?.Name?.slice(1), dn = db?.Name?.slice(1), nn = network?.Name;
  if (api?.Id !== target.apiId || db?.Id !== target.dbId || network?.Id !== target.networkId ||
    api?.Image !== target.apiImage || db?.Image !== target.dbImage ||
    api?.Config?.Labels?.['org.opencontainers.image.revision'] !== target.releaseSha ||
    !api?.State?.Running || !db?.State?.Running ||
    !apiName.test(an ?? '') || !dbName.test(dn ?? '') || !networkName.test(nn ?? '') ||
    nn !== dn.replace(/-db$/, '-net') || network?.Internal !== true ||
    db?.HostConfig?.NetworkMode !== nn ||
    Object.keys(db?.HostConfig?.PortBindings ?? {}).length !== 0 ||
    Object.keys(db?.NetworkSettings?.Networks ?? {}).length !== 1) fail();
  const dbNet = db.NetworkSettings.Networks[nn], apiNet = api?.NetworkSettings?.Networks?.[nn];
  if (!dbNet || !apiNet || dbNet.NetworkID !== target.networkId ||
    apiNet.NetworkID !== target.networkId || !ipv4.test(dbNet.IPAddress ?? '') ||
    !ipv4.test(apiNet.IPAddress ?? '') ||
    network?.Containers?.[target.dbId]?.Name !== dn ||
    network?.Containers?.[target.apiId]?.Name !== an) fail();
  // Env values are used only internally and never included in errors or output.
  const env = Object.fromEntries((api.Config.Env ?? []).map(s => {
    const i = s.indexOf('='); return [s.slice(0,i),s.slice(i+1)];
  }));
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { fail(); }
  if (!['test','development'].includes(env.NODE_ENV) ||
    env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED !== 'false' ||
    url.protocol !== 'postgresql:' || url.hostname !== dn || url.port !== '5432' ||
    url.pathname !== '/inventory_local_kds_clean_test' ||
    url.hash || [...url.searchParams.keys()].some(k => k !== 'schema') ||
    (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')) fail();
  return Object.freeze({ apiId:target.apiId, databaseHost:dn, databaseIp:dbNet.IPAddress,
    databaseName:'inventory_local_kds_clean_test', releaseSha:target.releaseSha });
}
