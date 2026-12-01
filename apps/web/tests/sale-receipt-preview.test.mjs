import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '../src/lib');
const pdf = () => new Blob(['%PDF-1.4\n% synthetic test bytes\n%%EOF'], { type: 'application/pdf' });

// Run the real helper AND apiFetchBlob; isolate only browser/network boundaries.
function browser({ blocked = false, response, openError, openerError, navigationError, closeError } = {}) {
  const events = [];
  const requests = [];
  const navigations = [];
  const created = [];
  const revoked = [];
  const timers = new Map();
  let nextTimer = 0;
  let opener = { syntheticParent: true };
  const popup = {
    closed: false,
    get opener() { return opener; },
    set opener(value) {
      if (openerError) throw openerError;
      opener = value;
      events.push('detach-opener');
    },
    location: { replace(url) {
      if (navigationError) throw navigationError;
      navigations.push(url);
    } },
    close() {
      events.push('close');
      if (closeError) throw closeError;
      popup.closed = true;
    },
  };
  const window = {
    location: { origin: 'https://receipt.test' },
    open(...args) {
      events.push(['open', ...args]);
      if (openError) throw openError;
      return blocked ? null : popup;
    },
    setInterval(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
  };
  const context = vm.createContext({
    window, Blob, Headers, Response,
    process: { env: {} },
    URL: {
      createObjectURL(blob) {
        const url = `blob:https://receipt.test/${created.length + 1}`;
        created.push({ blob, url });
        return url;
      },
      revokeObjectURL(url) { revoked.push(url); },
    },
    fetch: async (url, init) => {
      events.push('fetch');
      requests.push({ url, init });
      return response ? response(url, init) : new Response(pdf());
    },
  });
  const modules = new Map();
  function load(name) {
    const filename = path.join(root, name);
    if (modules.has(filename)) return modules.get(filename);
    const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      fileName: filename,
    }).outputText;
    const module = { exports: {} };
    const require = createRequire(filename);
    vm.runInContext(`(function(require, module, exports) {${source}\n})`, context, { filename })(
      (dependency) => dependency === './api' ? load('api.ts') : require(dependency),
      module, module.exports,
    );
    modules.set(filename, module.exports);
    return module.exports;
  }
  const api = load('api.ts');
  api.setAccessToken('synthetic-test-token');
  const helper = load('sale-receipt-preview.ts');
  return { ...helper, api, events, requests, popup, navigations, created, revoked, timers,
    tick() { for (const { callback } of [...timers.values()]) callback(); } };
}

test('blocked popup rejects in Spanish without making any request', async () => {
  const view = browser({ blocked: true });
  await assert.rejects(view.openSaleReceiptPdf('sale-test'), /ventana|emergente|bloque/i);
  assert.equal(view.requests.length, 0);
  assert.equal(view.created.length, 0);
});

test('printer calibration opens only the protected read-only test PDF with the same popup safety', async () => {
  const view = browser();
  assert.equal(typeof view.openThermalPrinterTestPdf, 'function');
  await view.openThermalPrinterTestPdf();
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].url, 'https://receipt.test/api/settings/thermal-printer/test-pdf');
  assert.equal(view.requests[0].init.method, 'GET');
  assert.equal(view.popup.opener, null);
  assert.equal(view.navigations.length, 1);
});

test('opens synchronously, removes opener before fetching and navigates only to the authenticated PDF blob', async () => {
  let respond;
  const view = browser({ response: () => new Promise((resolve) => { respond = resolve; }) });
  const pending = view.openSaleReceiptPdf('sale/with?x=#y%z');
  assert.deepEqual(view.events, [['open', 'about:blank', '_blank'], 'detach-opener', 'fetch']);
  assert.equal(view.popup.opener, null);
  assert.equal(view.navigations.length, 0);
  const { url, init } = view.requests[0];
  assert.equal(url, 'https://receipt.test/api/sales/sale%2Fwith%3Fx%3D%23y%25z/receipt-pdf');
  assert.equal(init.method, 'GET');
  assert.equal(init.credentials, 'include');
  assert.equal(init.headers.get('Authorization'), 'Bearer synthetic-test-token');
  assert.equal(init.headers.get('Accept'), 'application/pdf');
  assert.equal(init.body, undefined);
  assert.ok(!url.includes('synthetic-test-token'));
  respond(new Response(pdf()));
  assert.equal(await pending, undefined);
  assert.deepEqual(view.navigations, ['blob:https://receipt.test/1']);
  assert.equal(await view.created[0].blob.text(), await pdf().text());
  assert.deepEqual(view.revoked, []);
});

for (const id of ['', ' ', ' sale-test', 'sale-test ', '.', '..', 'a\nb', 'a\u0000b', 'x'.repeat(201), '\ud800', null, undefined, 123]) {
  test(`invalid sale ID ${JSON.stringify(id)} opens nothing and fetches nothing`, async () => {
    const view = browser();
    await assert.rejects(view.openSaleReceiptPdf(id), /identificador|venta/i);
    assert.deepEqual(view.events, []);
    assert.equal(view.requests.length, 0);
  });
}

test('backend failure closes the blank popup and preserves the original ApiError', async () => {
  const view = browser({ response: () => new Response(null, { status: 403 }) });
  await assert.rejects(view.openSaleReceiptPdf('sale-test'), (error) => {
    assert.match(error.message, /PDF|recibo/i);
    assert.match(error.message, /permisos/i);
    assert.ok(error.cause instanceof view.api.ApiError);
    assert.equal(error.cause.status, 403);
    return true;
  });
  assert.equal(view.popup.closed, true);
  assert.deepEqual(view.navigations, []);
  assert.deepEqual(view.created, []);
});

test('network failure is not silently swallowed', async () => {
  const view = browser({ response: () => { throw new Error('synthetic offline'); } });
  await assert.rejects(view.openSaleReceiptPdf('sale-test'), (error) => {
    assert.match(error.message, /conexi[oó]n|red/i);
    assert.equal(error.cause.status, 0);
    return true;
  });
  assert.equal(view.popup.closed, true);
});

for (const [name, blob] of [
  ['HTML MIME', new Blob(['<html>not a PDF</html>'], { type: 'text/html' })],
  ['missing MIME', new Blob(['%PDF-1.4'])],
  ['empty PDF', new Blob([], { type: 'application/pdf' })],
  ['false PDF MIME', new Blob(['<html>not a PDF</html>'], { type: 'application/pdf' })],
  ['truncated header', new Blob(['%PDF'], { type: 'application/pdf' })],
  ['over 10 MiB', new Blob(['%PDF-', new Uint8Array(10 * 1024 * 1024 - 4)], { type: 'application/pdf' })],
]) {
  test(`${name} is rejected before creating a URL or navigating`, async () => {
    const view = browser({ response: () => new Response(blob) });
    await assert.rejects(view.openSaleReceiptPdf('sale-test'), /PDF|tama[nñ]o|vac[ií]o/i);
    assert.equal(view.popup.closed, true);
    assert.deepEqual(view.created, []);
    assert.deepEqual(view.navigations, []);
    assert.equal(view.timers.size, 0);
  });
}

test('accepts PDF MIME parameters without changing canonical bytes', async () => {
  const blob = new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf; charset=binary' });
  const view = browser({ response: () => new Response(blob) });
  await view.openSaleReceiptPdf('sale-test');
  assert.equal(await view.created[0].blob.text(), await blob.text());
  assert.equal(view.navigations.length, 1);
});

test('keeps the URL alive for the PDF viewer and revokes it once after the popup closes', async () => {
  const view = browser();
  await view.openSaleReceiptPdf('sale-test');
  assert.equal(view.timers.size, 1);
  for (const timer of view.timers.values()) assert.ok(timer.delay >= 500);
  for (let i = 0; i < 600; i++) view.tick();
  assert.deepEqual(view.revoked, []);
  view.popup.close();
  view.tick();
  view.tick();
  assert.deepEqual(view.revoked, ['blob:https://receipt.test/1']);
  assert.equal(view.timers.size, 0);
});

test('closing during fetch does not navigate or allocate a URL', async () => {
  let respond;
  const view = browser({ response: () => new Promise((resolve) => { respond = resolve; }) });
  const pending = view.openSaleReceiptPdf('sale-test');
  view.popup.close();
  respond(new Response(pdf()));
  await assert.rejects(pending, /cerr[oó]|cerrad/i);
  assert.deepEqual(view.navigations, []);
  assert.deepEqual(view.created, []);
  assert.equal(view.timers.size, 0);
});

test('navigation failure revokes its URL, stops polling and closes the popup', async () => {
  const original = new Error('synthetic navigation failure');
  const view = browser({ navigationError: original });
  await assert.rejects(view.openSaleReceiptPdf('sale-test'), (error) => error.cause === original);
  assert.equal(view.popup.closed, true);
  assert.deepEqual(view.revoked, ['blob:https://receipt.test/1']);
  assert.equal(view.timers.size, 0);
});

test('failure to remove opener closes the popup without fetching', async () => {
  const original = new Error('synthetic opener failure');
  const view = browser({ openerError: original });
  await assert.rejects(view.openSaleReceiptPdf('sale-test'), (error) => error.cause === original);
  assert.equal(view.popup.closed, true);
  assert.equal(view.requests.length, 0);
});

test('window.open failure is reported in Spanish with its cause and no fetch', async () => {
  const original = new Error('synthetic browser failure');
  const view = browser({ openError: original });
  await assert.rejects(view.openSaleReceiptPdf('sale-test'), (error) => {
    assert.match(error.message, /abrir|recibo/i);
    assert.equal(error.cause, original);
    return true;
  });
  assert.equal(view.requests.length, 0);
});

test('cleanup failure does not replace the backend error', async () => {
  const view = browser({ response: () => new Response(null, { status: 500 }), closeError: new Error('synthetic close failure') });
  await assert.rejects(view.openSaleReceiptPdf('sale-test'), (error) => error.cause?.status === 500);
  assert.ok(view.events.includes('close'));
  assert.deepEqual(view.navigations, []);
});


test('report previews reuse authenticated native PDF flow for all three report endpoints', async () => {
  for (const route of ['/reports/operational/pdf', '/reports/daily/2026-11-30/pdf', '/reports/daily-closures/cash-close-test_123/pdf']) {
    const view = browser();
    await view.openReportPdf(route);
    assert.equal(view.requests.length, 1);
    assert.equal(view.requests[0].url, 'https://receipt.test/api' + route);
    assert.equal(view.requests[0].init.headers.get('Authorization'), 'Bearer synthetic-test-token');
    assert.equal(view.popup.opener, null);
    assert.equal(view.navigations.length, 1);
    assert.equal(await view.created[0].blob.text(), await pdf().text());
    view.popup.close(); view.tick();
    assert.equal(view.revoked.length, 1);
  }
});

test('report preview refuses arbitrary endpoints and invalid PDFs', async () => {
  for (const route of ['https://other.invalid/pdf', '/reports/../sales/x/receipt-pdf', '/reports/daily-closures/a%2Fb/pdf', '/reports/daily-closures/x/pdf?token=x', '/reports/daily-closures/../pdf']) {
    const view = browser();
    await assert.rejects(view.openReportPdf(route), /ruta/i);
    assert.equal(view.requests.length, 0);
  }
  const view = browser({response: () => new Response(new Blob([], {type: 'application/pdf'}))});
  await assert.rejects(view.openReportPdf('/reports/operational/pdf'), /vac[ií]o/i);
  assert.equal(view.popup.closed, true);
  assert.equal(view.navigations.length, 0);
});
