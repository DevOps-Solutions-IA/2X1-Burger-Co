import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const filename = path.resolve(import.meta.dirname, '../src/app/(app)/settings/page.tsx');
const brandsFile = path.resolve(import.meta.dirname, '../src/features/products/CatalogBrandsManager.tsx');
function compile(fileName) {
  return ts.transpileModule(readFileSync(fileName, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName,
  }).outputText;
}
const outputText = compile(filename);
const brandsCode = compile(brandsFile);
const profile = {
  name: 'Synthetic business', logoUrl: '', address: 'Synthetic address', phone: 'test-phone', currency: 'COP',
  receiptTheme: 'sofia-black', extra: { footer: ['synthetic'], enabled: false }, productionEnabled: false,
};
const pos = { receiptFooter: 'Synthetic footer', allowOpenSaleWithoutSession: false };
const reports = { printSignature: false, timezone: 'America/Bogota' };
const whatsapp = { enabled: false, groupLabel: '', groupInviteCode: '', groupJid: '' };
const defaultThermal = { enabled: true, paperWidthMm: 80, mode: 'browser', printerName: '', status: 'DRIVER_NOT_VERIFIED' };
const defaultDeliveryOrigin = {
  origin: { latitude: null, longitude: null, label: '2X1 Burger Co', address: null, configured: false, source: 'missing' },
  providers: { enabled: false, geocoding: null, routing: null, weather: null },
  quoteReadiness: 'ORIGIN_COORDINATES_MISSING',
};
const records = (business) => [
  { key: 'business.profile', value: business },
  { key: 'pos.defaults', value: pos },
  { key: 'reports.daily-close', value: reports },
  { key: 'whatsapp.closing-summary', value: whatsapp },
];

function elements(node, predicate) {
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []),
    ...React.Children.toArray(node.props?.children).flatMap((child) => elements(child, predicate))];
}

// Execute the real page, hydration effect and submit handler; isolate hooks and I/O.
function settingsPage(business = profile, { thermal = defaultThermal, deliveryOrigin = defaultDeliveryOrigin, loading = false, failedQuery, pdfImpl, saveError, saving = false } = {}) {
  let data = records(business);
  const states = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  const effects = [];
  let effectIndex = 0;
  let pending;
  const requests = [];
  const invalidations = [];
  const refetches = [];
  const printCalls = [];
  const errors = [];
  const notices = [];
  const queryFns = new Map();
  const overrides = {
    react: {
      useState(initial) {
        const index = stateIndex++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
      },
      useRef(initial) { const index = refIndex++; refs[index] ??= { current: initial }; return refs[index]; },
      useEffect(callback, deps) {
        const index = effectIndex++;
        const previous = effects[index];
        const changed = !previous || deps.length !== previous.deps.length || deps.some((value, depIndex) => value !== previous.deps[depIndex]);
        effects[index] = { callback, deps, shouldRun: changed || previous.shouldRun };
      },
      useMemo: (callback) => callback(),
    },
    '@tanstack/react-query': {
      useQuery: ({ queryKey, queryFn }) => {
        queryFns.set(queryKey[0], queryFn);
        return {
          data: loading ? undefined : queryKey[0] === 'settings' ? data : queryKey[0] === 'settings-thermal-printer' ? thermal : queryKey[0] === 'settings-delivery-origin' ? deliveryOrigin : undefined,
          isPending: loading, isError: failedQuery === queryKey[0],
          error: failedQuery === queryKey[0] ? new Error('Synthetic load failure') : null,
          refetch: async () => { refetches.push(queryKey[0]); },
        };
      },
      useQueryClient: () => ({ invalidateQueries: async ({ queryKey }) => { invalidations.push(queryKey); } }),
      useMutation: (options) => ({ isPending: saving, mutate() {
        pending = Promise.resolve().then(() => options.mutationFn()).then(async (result) => {
          await options.onSuccess?.(result);
          return result;
        }, (error) => { options.onError?.(error); throw error; });
      } }),
    },
    '@/lib/api': { apiFetch: async (url, init) => {
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
      if (!init) return url === '/settings/delivery-origin' ? deliveryOrigin : thermal;
      if (saveError) throw saveError;
      return { success: true };
    } },
    '@/lib/sale-receipt-preview': { openThermalPrinterTestPdf: (...args) => {
      printCalls.push(args);
      return pdfImpl ? pdfImpl() : Promise.resolve();
    } },
    '@/features/settings/DeliveryTariffSettingsPanel': { DeliveryTariffSettingsPanel: () => null },
    '@/features/settings/KitchenDeviceSettingsPanel': { KitchenDeviceSettingsPanel: () => null },
    '@/features/settings/KitchenTimingSettingsPanel': { KitchenTimingSettingsPanel: () => null },
    '@/features/settings/WhatsAppSettingsPanel': { WhatsAppSettingsPanel: () => null },
    sonner: { toast: { success(message) { notices.push(message); }, error(message) { errors.push(message); } } },
    'lucide-react': new Proxy({}, { get: (_target, name) => name }),
  };
  function load(code, file) {
    const loaded = { exports: {} };
    vm.runInThisContext(`(function(require, module, exports) {${code}\n})`, { filename: file })(
      (name) => overrides[name] ?? (name.startsWith('@/components/ui/')
        ? new Proxy({}, { get: (_target, key) => key }) : require(name)), loaded, loaded.exports,
    );
    return loaded.exports;
  }
  overrides['@/features/auth/auth-provider'] = { useAuth: () => ({ user: null }) };
  const brands = load(brandsCode, brandsFile);
  assert.equal(typeof brands.CatalogBrandsManager, 'function');
  overrides['@/features/products/CatalogBrandsManager'] = brands;
  const page = load(outputText, filename);
  let tree;
  function render() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      stateIndex = 0;
      refIndex = 0;
      effectIndex = 0;
      tree = page.default();
      const pendingEffects = effects.filter((effect) => effect.shouldRun);
      if (!pendingEffects.length) return tree;
      pendingEffects.forEach((effect) => {
        effect.shouldRun = false;
        effect.callback();
      });
    }
    return tree;
  }
  render();
  function input(label) {
    const field = elements(tree, (node) => node.type === 'Field' && node.props.label === label)[0];
    assert.ok(field, `missing field: ${label}`);
    return field.props.children;
  }
  const textOf = (node) => typeof node === 'string' ? node :
    React.Children.toArray(node?.props?.children).map(textOf).join(' ');
  const button = (label) => elements(tree, (node) => node.type === 'Button' && textOf(node) === label)[0];
  return {
    brandPanels: () => elements(tree, (node) => node.type === brands.CatalogBrandsManager).length,
    input, requests, invalidations, refetches, printCalls, errors, notices, button,
    readThermal: () => queryFns.get('settings-thermal-printer')(),
    readDeliveryOrigin: () => queryFns.get('settings-delivery-origin')(),
    text: () => textOf(tree),
    edit(label, value) { input(label).props.onChange({ target: { value } }); render(); },
    toggleThermal(value) {
      const toggle = elements(tree, (node) => node.type === 'input' && node.props['aria-label'] === 'Habilitar impresión térmica')[0];
      assert.ok(toggle, 'missing thermal toggle');
      toggle.props.onChange({ target: { checked: value } });
      render();
    },
    async testPrint() {
      const control = button('Probar impresión');
      assert.ok(control, 'missing test print button');
      const result = control.props.onClick();
      render();
      await result;
      render();
    },
    refresh(business) { data = records(business); render(); },
    async save() {
      elements(tree, (node) => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
      await pending;
      return requests.at(-1)?.body.items ?? [];
    },
    async saveOrigin() {
      elements(tree, (node) => node.type === 'form')[1].props.onSubmit({ preventDefault() {} });
      if (pending) {
        try { await pending; } catch { /* The caller inspects the surfaced validation error. */ }
      }
      return requests.at(-1);
    },
    checkboxes: () => elements(tree, (node) => node.type === 'input' && node.props.type === 'checkbox'),
  };
}

test('hydrates canonical NIT and business email as editable strings without losing leading zeros', () => {
  const view = settingsPage({ ...profile, nit: '00123-test', taxId: 'legacy-test', email: 'Billing@example.test' });
  assert.equal(view.input('NIT').props.value, '00123-test');
  assert.equal(view.input('Correo del negocio').props.value, 'Billing@example.test');
  assert.equal(view.input('Correo del negocio').props.type, 'email');
  assert.ok(!view.input('NIT').props.disabled);
  assert.ok(!view.input('Correo del negocio').props.disabled);
});

for (const nit of [undefined, null]) {
  test(`hydrates legacy taxId when nit is ${nit}`, async () => {
    const view = settingsPage({ ...profile, nit, taxId: '000-legacy-test', email: 'legacy@example.test' });
    assert.equal(view.input('NIT').props.value, '000-legacy-test');
    const saved = (await view.save())[0].value;
    assert.equal(saved.nit, '000-legacy-test');
    assert.equal(saved.taxId, '000-legacy-test');
    assert.equal(saved.email, 'legacy@example.test');
  });
}

test('normalizes stored scalar NIT/email to strings rather than number inputs', () => {
  const view = settingsPage({ ...profile, taxId: 123, email: 456 });
  assert.equal(view.input('NIT').props.value, '123');
  assert.equal(view.input('Correo del negocio').props.value, '456');
  assert.notEqual(view.input('NIT').props.type, 'number');
});

test('an explicitly blank NIT does not resurrect the legacy taxId', async () => {
  const view = settingsPage({ ...profile, nit: '', taxId: 'legacy-test' });
  assert.equal(view.input('NIT').props.value, '');
  assert.equal((await view.save())[0].value.nit, '');
});

test('an unedited save preserves unknown business profile keys', async () => {
  const view = settingsPage();
  const saved = (await view.save())[0].value;
  assert.equal(saved.receiptTheme, 'sofia-black');
  assert.deepEqual(saved.extra, { footer: ['synthetic'], enabled: false });
  assert.equal(saved.productionEnabled, false);
});

for (const business of [profile, {}]) {
  test(`absent NIT/email stay empty without invented defaults (${Object.keys(business).length} existing keys)`, async () => {
    const view = settingsPage(business);
    assert.equal(view.input('NIT').props.value, '');
    assert.equal(view.input('Correo del negocio').props.value, '');
    const saved = (await view.save())[0].value;
    assert.equal(saved.nit, '');
    assert.equal(saved.email, '');
  });
}

test('saving edited business fields preserves unknown profile keys and leaves other settings untouched', async () => {
  const original = { ...profile, nit: 'old-test', taxId: 'legacy-test', email: 'old@example.test' };
  const before = structuredClone(original);
  const view = settingsPage(original);
  for (const [label, value] of [
    ['Nombre del negocio', 'Edited synthetic business'], ['NIT', '00042-test'],
    ['Correo del negocio', 'Accounts@example.test'], ['Logo URL', 'https://example.test/logo.png'],
    ['Teléfono', 'edited-test-phone'], ['Dirección', 'Edited synthetic address'], ['Moneda', 'COP'],
  ]) view.edit(label, value);
  const items = await view.save();
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].url, '/settings');
  assert.equal(view.requests[0].method, 'PATCH');
  assert.deepEqual(items.map((item) => item.key), ['business.profile', 'pos.defaults', 'reports.daily-close', 'printing.thermal']);
  assert.deepEqual(items[0].value, {
    ...original, name: 'Edited synthetic business', nit: '00042-test', email: 'Accounts@example.test',
    logoUrl: 'https://example.test/logo.png', phone: 'edited-test-phone', address: 'Edited synthetic address', currency: 'COP',
  });
  assert.deepEqual(items[1].value, pos);
  assert.deepEqual(items[2].value, reports);
  assert.deepEqual(original, before);
  assert.deepEqual(view.invalidations, [['settings'], ['settings-thermal-printer'], ['thermal-printer']]);
  const checkboxes = view.checkboxes().filter((node) => node.props['aria-label'] !== 'Habilitar impresión térmica');
  assert.deepEqual(checkboxes.map((node) => node.props.checked), [false, false]);
});

test('thermal defaults are enabled, 80 mm and browser-only without claiming a connected printer', async () => {
  const view = settingsPage();
  assert.equal(view.input('Ancho del papel').props.value, 80);
  assert.equal(view.input('Modo de impresión').props.value, 'Controlador del equipo / navegador');
  assert.equal(view.input('Modo de impresión').props.readOnly, true);
  assert.equal(view.input('Nombre de referencia').props.value, '');
  assert.match(view.text(), /Configuración cargada/);
  assert.match(view.text(), /no (confirma|verifica|equivale).*conexi[oó]n f[ií]sica/i);
  assert.match(view.text(), /controlador no verificado/i);
  const saved = (await view.save()).find((item) => item.key === 'printing.thermal').value;
  assert.deepEqual(saved, { enabled: true, paperWidthMm: 80, mode: 'browser', printerName: '' });
  assert.equal(view.printCalls.length, 0);
});

test('printer status is read through apiFetch using the dedicated GET, not a provider or connection API', async () => {
  const view = settingsPage();
  await view.readThermal();
  assert.deepEqual(view.requests, [{ url: '/settings/thermal-printer', method: 'GET', body: undefined }]);
  assert.equal(view.printCalls.length, 0);
});

test('shows the verified local pin as an unsaved suggestion and never claims external quoting is active', () => {
  const view = settingsPage();
  assert.equal(view.input('Latitud').props.value, '3.2546323');
  assert.equal(view.input('Longitud').props.value, '-76.5565635');
  assert.equal(view.input('Dirección de origen').props.value, 'Cra 22 # 8A SUR - 04 Local 3');
  assert.match(view.text(), /a[uú]n no est[aá] guardada/i);
  assert.match(view.text(), /proveedores externos desactivados/i);
  assert.doesNotMatch(view.text(), /C[aá]lculo autom[aá]tico activo/i);
});

test('reads route provider readiness from the dedicated API endpoint without requesting provider secrets', async () => {
  const view = settingsPage();
  await view.readDeliveryOrigin();
  assert.deepEqual(view.requests, [{ url: '/settings/delivery-origin', method: 'GET', body: undefined }]);
});

test('persists the editable base location through the audited settings endpoint only', async () => {
  const view = settingsPage();
  view.edit('Latitud', '3.255');
  view.edit('Longitud', '-76.557');
  view.edit('Dirección de origen', 'Dirección comercial actualizada');

  await view.saveOrigin();

  const request = view.requests.at(-1);
  assert.equal(request.url, '/settings');
  assert.equal(request.method, 'PATCH');
  assert.deepEqual(request.body.items, [{
    key: 'delivery.origin',
    category: 'delivery',
    description: 'Ubicación base para consultas de domicilio',
    value: {
      latitude: 3.255,
      longitude: -76.557,
      label: '2X1 Burger Co',
      address: 'Dirección comercial actualizada',
    },
  }]);
  assert.ok(view.invalidations.some(([key]) => key === 'settings-delivery-origin'));
});

test('rejects an incomplete or out-of-range origin pair before sending a settings request', async () => {
  const view = settingsPage();
  view.edit('Longitud', '');
  await view.saveOrigin();
  assert.equal(view.requests.some(({ method }) => method === 'PATCH'), false);
  assert.ok(view.errors.length > 0);

  view.edit('Longitud', '-181');
  await view.saveOrigin();
  assert.equal(view.requests.some(({ method }) => method === 'PATCH'), false);
});

test('blocks origin changes until the backend confirms the current configuration', () => {
  for (const options of [{ loading: true }, { failedQuery: 'settings-delivery-origin' }]) {
    const view = settingsPage(profile, options);
    assert.equal(view.button('Guardar ubicación base').props.disabled, true);
  }
});

test('missing legacy thermal fields default to enabled and 80 mm without a printer name', async () => {
  const view = settingsPage(profile, { thermal: {} });
  const saved = (await view.save()).find((item) => item.key === 'printing.thermal').value;
  assert.deepEqual(saved, { enabled: true, paperWidthMm: 80, mode: 'browser', printerName: '' });
});

test('thermal roundtrip reads the dedicated response and writes only its strict editable settings', async () => {
  const view = settingsPage(profile, { thermal: { ...defaultThermal, enabled: false, paperWidthMm: 58, printerName: 'Synthetic USB reference' } });
  assert.equal(view.input('Ancho del papel').props.value, 58);
  assert.equal(view.input('Nombre de referencia').props.value, 'Synthetic USB reference');
  assert.equal(view.button('Probar impresión').props.disabled, true);
  await view.testPrint();
  assert.equal(view.printCalls.length, 0);
  view.toggleThermal(true);
  view.edit('Ancho del papel', '80');
  view.edit('Nombre de referencia', 'Edited USB reference');
  const items = await view.save();
  assert.deepEqual(items.find((item) => item.key === 'printing.thermal').value,
    { enabled: true, paperWidthMm: 80, mode: 'browser', printerName: 'Edited USB reference' });
  assert.equal(items[0].value.receiptTheme, 'sofia-black');
  assert.deepEqual(items[0].value.extra, profile.extra);
  assert.deepEqual(items[1].value, pos);
  assert.deepEqual(items[2].value, reports);
});

test('58 mm remains an explicit saved option and disabled stays false', async () => {
  const view = settingsPage();
  view.toggleThermal(false);
  view.edit('Ancho del papel', '58');
  const config = (await view.save()).find((item) => item.key === 'printing.thermal').value;
  assert.deepEqual(config, { enabled: false, paperWidthMm: 58, mode: 'browser', printerName: '' });
});

test('test print calls the shared helper synchronously, with no arguments, save or physical success claim', async () => {
  let finish;
  const view = settingsPage(profile, { pdfImpl: () => new Promise((resolve) => { finish = resolve; }) });
  const pending = view.testPrint();
  pending.catch(() => {});
  assert.deepEqual(view.printCalls, [[]]);
  assert.equal(view.requests.length, 0);
  assert.equal(view.button('Probar impresión').props.disabled, true);
  await view.testPrint();
  assert.equal(view.printCalls.length, 1);
  finish();
  await pending;
  assert.equal(view.button('Probar impresión').props.disabled, false);
  assert.deepEqual(view.notices, []);
});

test('test print surfaces the helper rejection without reporting connection success', async () => {
  const view = settingsPage(profile, { pdfImpl: () => Promise.reject(new Error('Ventana emergente bloqueada')) });
  await view.testPrint();
  assert.deepEqual(view.errors, ['Ventana emergente bloqueada']);
  assert.equal(view.button('Probar impresión').props.disabled, false);
  assert.deepEqual(view.notices, []);
});

test('unsaved thermal edits must be saved before testing the stored driver configuration', async () => {
  const view = settingsPage();
  view.edit('Ancho del papel', '58');
  assert.equal(view.button('Probar impresión').props.disabled, true);
  await view.testPrint();
  assert.equal(view.printCalls.length, 0);
  assert.match(view.text(), /guarda.*antes de probar/i);
});

for (const options of [{ loading: true }, { failedQuery: 'settings' }, { failedQuery: 'settings-thermal-printer' }]) {
  test(`loading/error blocks save and testing (${JSON.stringify(options)})`, async () => {
    const view = settingsPage(profile, options);
    assert.equal(view.button('Guardar configuración').props.disabled, true);
    assert.equal(view.button('Probar impresión').props.disabled, true);
    await view.save();
    await view.testPrint();
    assert.deepEqual(view.requests, []);
    assert.deepEqual(view.printCalls, []);
    if (options.loading) {
      assert.match(view.text(), /cargando configuraci[oó]n/i);
    } else {
      assert.match(view.text(), /no (se )?(pudo|pudimos).*cargar/i);
      await view.button('Reintentar').props.onClick();
      assert.deepEqual(view.refetches, ['settings', 'settings-thermal-printer']);
    }
  });
}

test('saving state blocks a driver test and never triggers automatic printing', async () => {
  const view = settingsPage(profile, { saving: true });
  assert.equal(view.button('Probar impresión').props.disabled, true);
  await view.testPrint();
  assert.equal(view.printCalls.length, 0);
});

test('save rejection preserves entered printer fields and does not open the PDF', async () => {
  const view = settingsPage(profile, { saveError: new Error('No fue posible guardar') });
  view.edit('Nombre de referencia', 'Unsaved synthetic reference');
  await assert.rejects(view.save(), /guardar/);
  assert.equal(view.input('Nombre de referencia').props.value, 'Unsaved synthetic reference');
  assert.deepEqual(view.errors, ['No fue posible guardar']);
  assert.equal(view.printCalls.length, 0);
  assert.deepEqual(view.notices, []);
});

test('save uses unknown keys from the current refetched profile, not just its first hydration', async () => {
  const view = settingsPage({ ...profile, nit: 'first-test', email: 'first@example.test' });
  view.refresh({ ...profile, nit: 'second-test', email: 'second@example.test', addedByOwner: { keep: true } });
  assert.equal(view.input('NIT').props.value, 'second-test');
  assert.equal(view.input('Correo del negocio').props.value, 'second@example.test');
  view.edit('NIT', '000-updated-test');
  const saved = (await view.save())[0].value;
  assert.equal(saved.nit, '000-updated-test');
  assert.deepEqual(saved.addedByOwner, { keep: true });
});

test('settings includes the actual catalog brands panel exactly once', () => {
  assert.equal(settingsPage().brandPanels(), 1);
});
