import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(import.meta.dirname, '../src/features/kitchen');
const actor = { sub: 'actor', roles: ['cashier'], permissions: ['orders.read'] };
const order = (id, status = 'OPEN', type = 'COUNTER') => ({
  id, number: `CMD-${id}`, revision: 7, status, type, servedAt: null,
  openedAt: '2026-11-04T12:00:00Z', updatedAt: '2026-11-04T12:00:00Z', notes: 'Sin salsa',
  table: null, items: [{ id: `item-${id}`, productId: 'burger', quantity: 2, notes: 'Sin cebolla',
    modifiersSnapshot: [{ name: 'Extra queso', price: 999999 }], product: { name: 'Burger doble', code: 'BG' } }],
  total: 999999, customer: { name: 'SECRET_CUSTOMER', phone: 'SECRET_PHONE' },
});

function view({ user = actor, loading = false, query = {}, audioStatus = 'ready', device = { state: 'checking' }, loggingOut = false, bootstrapUnavailable = false } = {}) {
  let queueCalls = 0;
  const queueOptions = [];
  const serveProps = [];
  const snapshot = { canRead: true, data: [], isPending: false, isError: false, isFetching: false,
    dataUpdatedAt: Date.now(), isStaleData: false, streamStatus: 'open', refetch() {}, ...query };
  function load(name) {
    const filename = path.join(root, name);
    const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
      fileName: filename,
    }).outputText;
    const module = { exports: {} };
    vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })((dependency) => {
      if (dependency === '@/features/auth/auth-provider') return { useAuth: () => ({ user, loading, loggingOut, bootstrapUnavailable }) };
      if (dependency === '@/features/auth/SessionRecovery') return load('../auth/SessionRecovery.tsx');
      if (dependency === './useKitchenTvQueue') return { useKitchenTvQueue: (options) => {
        queueCalls++; queueOptions.push(options); return snapshot;
      } };
      if (dependency === './useKitchenDeviceQueue') return { useKitchenDeviceQueue: () => device };
      if (dependency === './useKitchenTiming') return { useKitchenTiming: () => ({ data: { attention: 20, delayed: 25 }, isError: false }) };
      if (dependency === './useKitchenAlerts') return { useKitchenAlerts: () => ({ status: audioStatus, enableAudio: async () => {} }) };
      // Static React cannot measure DOM. Exercise the real paginator with deterministic sizes;
      // browser geometry is a separate integration gate, not implied by this renderer.
      if (dependency === './useKitchenDisplay') return { useKitchenDisplay: (orders) => {
        const layout = load('kitchen-card-layout.ts').fitKitchenCards(orders, { width: 1880, height: 960, scale: 1,
          measure: (order, position, blocks) => ({ header: 120, content: blocks.reduce((sum, block) => sum + 32 * Math.max(1, Math.ceil(block.text.length / 40)), 0) }),
        });
        return {
          ...layout,
          viewportRef: { current: null }, measurementRef: { current: null }, ready: true, error: null,
        };
      } };
      if (dependency === './useKitchenBoardMotion') return { useKitchenBoardMotion() {} };
      if (dependency === './ServeOrderButton') return { ServeOrderButton: (props) => {
        serveProps.push(props);
        return React.createElement('button', { disabled: props.disabled }, 'SERVIDA');
      } };
      if (dependency === '@/lib/api') return { apiFetch() { throw new Error('Unexpected API call during static render'); } };
      if (dependency === '@/components/ui/card') return { Card: 'section' };
      if (dependency === '@/components/ui/field') return { Field: ({ label, children }) => React.createElement('label', null, label, children) };
      if (dependency === '@/components/ui/input') return { Input: 'input' };
      if (dependency === '@/components/ui/button') return { Button: ({ asChild, size, variant, children, ...props }) =>
        asChild ? React.cloneElement(React.Children.only(children), props) : React.createElement('button', props, children) };
      if (dependency === 'next/link') return { __esModule: true, default: 'a' };
      if (dependency.endsWith('.module.css')) return { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) };
      if (dependency.startsWith('./')) {
        const base = dependency.slice(2);
        return load(`${base}${existsSync(path.join(root, `${base}.tsx`)) ? '.tsx' : '.ts'}`);
      }
      return require(dependency);
    }, module, module.exports);
    return module.exports;
  }
  return {
    render(name, exported, props) { return renderToStaticMarkup(React.createElement(load(`${name}.tsx`)[exported ?? name], props)); },
    queueCalls: () => queueCalls, queueOptions, serveProps, load,
  };
}

test('TV requires a session, allowed role and orders.read before mounting queue reader', () => {
  for (const options of [{ user: null }, { loading: true },
    { user: { ...actor, permissions: [] } }, { user: { ...actor, roles: ['waiter'] } }]) {
    const screen = view(options);
    const html = screen.render('KitchenTvPage');
    assert.equal(screen.queueCalls(), 0);
    assert.ok(!html.includes('Burger doble'));
    assert.match(html, /data-testid="kitchen-login-shell"/);
    assert.match(html, /\/brand\/sidebar-logo\.png/);
    assert.doesNotMatch(html, /<a\b|<button\b|<form\b|<h[1-6]\b|<p\b/);
  }
});

test('kitchen standby is only the official centered logo on black, with no order reads', () => {
  const screen = view({ user: null });
  const html = screen.render('KitchenTvPage');
  assert.match(html, /data-testid="kitchen-login-shell"/);
  assert.match(html, /bg-black/);
  assert.match(html, /place-items-center/);
  assert.match(html, /\/brand\/sidebar-logo\.png/);
  assert.doesNotMatch(html, /<a\b|<button\b|<form\b|<h[1-6]\b|<p\b|>[^<]*[a-zA-Z][^<]*</);
  assert.equal(screen.queueCalls(), 0);
});

test('cocina is the canonical route and legacy TV redirects without duplicating the board', () => {
  const routes = path.resolve(root, '../../app/(kitchen)');
  const canonical = path.join(routes, 'cocina/page.tsx');
  assert.ok(existsSync(canonical));
  assert.match(readFileSync(canonical, 'utf8'), /return <KitchenUnifiedPage \/>/);
  for (const alias of ['pantalla', 'operativa']) {
    assert.match(readFileSync(path.join(routes, `cocina/${alias}/page.tsx`), 'utf8'), /redirect\('\/cocina'\)/);
  }
  assert.match(readFileSync(path.join(routes, 'cocina/vincular/page.tsx'), 'utf8'), /redirect\('\/cocina'\)/);
  const legacy = readFileSync(path.join(routes, 'TV/page.tsx'), 'utf8');
  assert.match(legacy, /redirect\('\/cocina'\)/);
  assert.doesNotMatch(legacy, /<KitchenTvPage/);
});

test('TV renders projected queue details read-only, all types, notes and no financial/contact fields', () => {
  const screen = view({ query: { data: ['DINE_IN', 'COUNTER', 'TAKEAWAY', 'DELIVERY']
    .map((type, i) => ({ ...order(String(i), i === 0 ? 'PAID' : 'OPEN', type),
      table: type === 'DINE_IN' ? { label: 'Mesa08' } : null,
      assignedWaiter: { fullName: 'Ana Operadora' } })) } });
  const html = screen.render('KitchenTvPage');
  assert.deepEqual(screen.queueOptions, [{ preparationOnly: true }]);
  for (const text of ['Burger doble', 'Sin cebolla', 'Sin salsa', 'Extra queso',
    'Mesa08', 'Mostrador', 'Para llevar', 'Domicilio', 'Ana Operadora', 'Turno 1']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Referencia|CMD-[0-3]/);
  for (const text of ['SECRET_CUSTOMER', 'SECRET_PHONE', '999999']) assert.ok(!html.includes(text), text);
  assert.equal(screen.serveProps.length, 0);
  assert.ok(!html.includes('AppShell'));
  assert.match(html, /<time dateTime="2026-11-04T12:00:00Z"/);
});

test('TV uses exact table title without redundant references and keeps the second-ticket badge', () => {
  const html = view({ query: { data: [
    { ...order('first', 'OPEN', 'DINE_IN'), table: { label: '08' }, assignedWaiter: { fullName: 'Laura Perez' } },
    order('second', 'OPEN', 'TAKEAWAY'),
  ] } }).render('KitchenTvPage');
  assert.match(html, /<h2[^>]*>08<\/h2>/);
  assert.doesNotMatch(html, /Mesa \/|MESA-1208|Referencia|CMD-first|CMD-second/);
  assert.match(html, /<span[^>]*>SIGUIENTE<\/span>/);
  assert.match(html, /\/brand\/sidebar-logo\.png/);
  assert.doesNotMatch(html, /<button|Actualizar|SERVIDA/);
});

test('the operational header shows the delivery type and projected name without contact data', () => {
  for (const type of ['COUNTER', 'TAKEAWAY', 'DELIVERY']) {
    const ticket = { ...order('named', 'OPEN', type), customerName: '  Cliente de prueba  ',
      customerPhone: 'PRIVATE_PHONE', deliveryAddress: 'PRIVATE_ADDRESS' };
    const before = JSON.stringify(ticket);
    const html = view({ query: { data: [ticket] } }).render('KitchenTvPage');
    const title = type === 'DELIVERY' ? 'Domicilio' : 'Cliente de prueba';
    assert.ok(html.includes(`>${title}</h2>`));
    if (type === 'DELIVERY') assert.match(html, /Para empacar.*Cliente: Cliente de prueba.*Creada/);
    else assert.doesNotMatch(html, /Cliente: Cliente de prueba/);
    assert.doesNotMatch(html, /Referencia|CMD-named|PRIVATE_PHONE|PRIVATE_ADDRESS|SECRET_CUSTOMER|SECRET_PHONE/);
    assert.equal(JSON.stringify(ticket), before);
  }
});

test('missing projected names use channel labels, never table, notes or nested customer identity', () => {
  for (const [type, label] of [['COUNTER', 'Mostrador'], ['TAKEAWAY', 'Para llevar'], ['DELIVERY', 'Domicilio']]) {
    for (const customerName of [undefined, null, '', '   ']) {
      const html = view({ query: { data: [{ ...order('fallback', 'OPEN', type), customerName,
        table: { label: 'NOT_A_TABLE' } }] } }).render('KitchenTvPage');
      assert.ok(html.includes(`>${label}</h2>`));
      assert.doesNotMatch(html, /NOT_A_TABLE|SECRET_CUSTOMER|SECRET_PHONE|CMD-fallback|Referencia/);
    }
  }
  const html = view({ query: { data: [{ ...order('table', 'OPEN', 'DINE_IN'),
    table: { label: 'Mesa Jardin' }, customerName: 'NOT_THE_TITLE', assignedWaiter: { fullName: 'Ana Operadora' } }] } }).render('KitchenTvPage');
  assert.match(html, />Mesa Jardin<\/h2>/);
  assert.match(html, /Mesero: Ana Operadora/);
  assert.doesNotMatch(html, /NOT_THE_TITLE|CMD-table|Referencia/);
});

test('TV has a clean Cocina header with meaningful connection and sound status', () => {
  const html = view({ query: { data: [order('one'), order('two')] } }).render('KitchenTvPage');
  assert.match(html, /<h1[^>]*>Cocina<\/h1>/);
  assert.match(html, /Conexion: en vivo/);
  assert.match(html, /Sonido: listo/);
  assert.doesNotMatch(html, /Cocina en orden|Solo lectura|Turno =|Cambio automatico|Pagina \d/);
  assert.match(html, /<span[^>]*>LÍDER<\/span>/);
  assert.match(html, /<span[^>]*>SIGUIENTE<\/span>/);
});

test('TV fixes the first capacity orders in equal cells rather than rotating whole pages', () => {
  const html = view({ query: { data: Array.from({ length: 13 }, (_, i) => order(`fifo-${i}`)) } }).render('KitchenTvPage');
  assert.match(html, /data-columns="4"/);
  assert.match(html, /data-rows="3"/);
  assert.match(html, /data-capacity="12"/);
  assert.match(html, /data-waiting="1"/);
  assert.match(html, /grid-template-rows:repeat\(3, minmax\(0, 1fr\)\)/);
  assert.equal((html.match(/data-testid="kitchen-ticket"/g) ?? []).length, 12);
  for (let i = 0; i < 12; i++) assert.match(html, new RegExp(`data-order-id="fifo-${i}"`));
  assert.ok(!html.includes('CMD-fifo-12'));
  assert.match(html, /1 en espera/);
  assert.doesNotMatch(html, /data-page=|data-pages=/);
});

test('TV keeps an exceptionally long order whole and enables automatic reading without parts', () => {
  const html = view({ query: { data: [{ ...order('long'), notes: 'NOTA COMPLETA '.repeat(300) }, order('next')] } }).render('KitchenTvPage');
  assert.equal((html.match(/data-testid="kitchen-ticket"/g) ?? []).length, 1);
  assert.equal((html.match(/data-order-id="long"/g) ?? []).length, 1);
  assert.match(html, /data-order-id="long" data-service="counter" data-auto-scroll="true" data-position="1"/);
  assert.match(html, /aria-label="Comanda Mostrador, turno 1"/);
  assert.match(html, new RegExp('Nota de comanda: ' + 'NOTA COMPLETA '.repeat(300)));
  assert.doesNotMatch(html, /data-parts|data-part=|CMD-next/);
  assert.match(html, /data-source-id="item-long:item" data-offset="0"/);
  assert.match(html, /data-source-id="item-long:note" data-offset="0"/);
  assert.doesNotMatch(html, /<button|SERVIDA/);
});

test('measurement host retains every exact probe without impersonating a visible ticket', () => {
  const html = view({ query: { data: [order('probe')] } }).render('KitchenTvPage');
  const host = html.slice(html.indexOf('data-testid="kitchen-measurement"'));
  for (const probe of ['header', 'title', 'detail', 'turn', 'block', 'destination', 'badge', 'created', 'elapsed']) {
    assert.ok(host.includes(`data-measure="${probe}"`), probe);
  }
  assert.doesNotMatch(host, /data-testid="kitchen-ticket"|CMD-probe|Burger doble/);
});

test('TV always reserves the same queue footer height without empty-state filler', () => {
  for (const count of [2, 12, 13]) {
    const html = view({ query: { data: Array.from({ length: count }, (_, i) => order(`footer-${i}`)) } }).render('KitchenTvPage');
    assert.match(html, /<footer[^>]*data-testid="kitchen-page-status"/);
    if (count <= 12) assert.match(html, /data-testid="kitchen-page-status" aria-hidden="true"><\/footer>/);
    else assert.match(html, /data-testid="kitchen-page-status"[^>]*><span>1 en espera<\/span>/);
  }
});

test('part indicators are absent even when automatic reading is needed', () => {
  const single = view({ query: { data: [order('single')] } }).render('KitchenTvPage');
  assert.doesNotMatch(single, /Parte 1\/1|data-testid="kitchen-ticket-part"/);
  const multiple = view({ query: { data: [{ ...order('multiple'), notes: 'Nota extensa '.repeat(300) }] } }).render('KitchenTvPage');
  assert.doesNotMatch(multiple, /kitchen-ticket-part|ticketFooter|data-parts|data-part=/);
  const header = multiple.match(/data-testid="kitchen-ticket-header"[^>]*>(.*?)<\/header>/)?.[1];
  assert.ok(header);
  assert.doesNotMatch(header, /kitchen-ticket-part|data-measure="part"/);
});

test('TV uses corporate equal-card surfaces and a readable fixed scale, never clipped source text', () => {
  const css = readFileSync(path.join(root, 'kitchen-display.module.css'), 'utf8');
  assert.match(css, /--kds-unit:\s*clamp\(1px, calc\(100dvh \/ 1080\), 2px\)/);
  assert.match(css, /gap:\s*calc\(12 \* var\(--kds-unit\)\)/);
  assert.match(css, /border-radius:\s*calc\(23\.2 \* var\(--kds-unit\)\)/);
  assert.match(css, /\.ticket\[data-position='1'\] \.badge\s*\{[^}]*background:\s*var\(--kds-ink\)/);
  assert.match(css, /\.ticket\[data-service='pack'\]\s*\{[^}]*--ticket-accent:\s*var\(--kds-orange\)/);
  assert.match(css, /\.ticket\[data-service='table'\]\s*\{[^}]*--ticket-accent:\s*var\(--kds-yellow\)/);
  assert.doesNotMatch(css, /align-self:\s*start|line-clamp|text-overflow:\s*ellipsis|zoom:/);
});

test('real CSS keeps equal readable cells and compact headers at 2/12/13 and narrow layouts', {
  skip: process.env.KDS_VISUAL_GEOMETRY !== 'true',
}, async () => {
  // Opt-in browser check: isolated HTML fixtures, no API, auth injection or database.
  const { chromium } = require('@playwright/test');
  const fontRoot = path.resolve(root, '../../../node_modules');
  const font = (file) => readFileSync(path.join(fontRoot, file)).toString('base64');
  const css = `
    @font-face { font-family: 'Montserrat Variable'; src: url(data:font/woff2;base64,${font('@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2')}); font-weight: 100 900; }
    @font-face { font-family: Poppins; src: url(data:font/woff2;base64,${font('@fontsource/poppins/files/poppins-latin-800-normal.woff2')}); font-weight: 800; }
    * { box-sizing: border-box; border-width: 0; border-style: solid; }
    html, body { margin: 0; padding: 0; font-size: 16px; line-height: 1.5; }
    h1, h2, p { margin: 0; }
    :root { --font-body: 'Montserrat Variable'; --font-heading: Poppins; }
  ` + readFileSync(path.join(root, 'kitchen-display.module.css'), 'utf8');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());
    for (const [width, height, count] of [[1920, 1080, 2], [1920, 1080, 12], [1920, 1080, 13], [3840, 2160, 12], [1024, 768, 6], [2048, 2160, 6]]) {
      await page.setViewportSize({ width, height });
      const orders = Array.from({ length: count }, (_, i) => ({
        ...order(String(i).padStart(5, '0'), 'OPEN', i % 3 === 0 ? 'DINE_IN' : i % 3 === 1 ? 'COUNTER' : 'DELIVERY'),
        table: { label: '08' }, assignedWaiter: { fullName: 'Laura Perez' }, openedAt: new Date().toISOString(),
      }));
      await page.setContent(`<style>${css}</style>${view({ query: { data: orders } }).render('KitchenTvPage')}`);
      await page.evaluate(() => document.fonts.ready);
      const geometry = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid="kitchen-ticket"]')];
        const scale = parseFloat(getComputedStyle(document.querySelector('.viewport')).fontSize) / 20;
        const boxes = cards.map((card) => card.getBoundingClientRect());
        return {
          count: cards.length, equal: boxes.every((box) => Math.abs(box.width - boxes[0].width) < 1 && Math.abs(box.height - boxes[0].height) < 1),
          width: boxes[0].width / scale, height: boxes[0].height / scale,
          headers: cards.map((card) => card.querySelector('header').getBoundingClientRect().height / scale),
          titleFits: cards.every((card) => {
            const title = card.querySelector('[data-testid="kitchen-ticket-title"]');
            const bounds = title.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(title);
            return title.scrollHeight <= title.clientHeight + 1 && [...range.getClientRects()].every(rect =>
              rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1 &&
              rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1);
          }),
          products: cards.map((card) => parseFloat(getComputedStyle(card.querySelector('[data-kind="item"]')).fontSize) / scale),
          footer: document.querySelector('.pageFooter').getBoundingClientRect().height / scale,
          pendingSize: parseFloat(getComputedStyle(document.querySelector('.pending strong')).fontSize) / scale,
          boardBackground: getComputedStyle(document.querySelector('.board')).backgroundColor,
          headerBackground: getComputedStyle(document.querySelector('.boardHeader')).backgroundColor,
          headingColor: getComputedStyle(document.querySelector('.heading')).color,
        };
      });
      assert.equal(geometry.count, Math.min(12, count));
      assert.ok(geometry.equal, `${width}: equal cells`);
      assert.ok(geometry.titleFits, `${width}: native Poppins glyphs must fit the title line box`);
      assert.ok(geometry.width >= 320 && geometry.height >= 260, `${width}: readable cells`);
      assert.ok(Math.max(...geometry.headers) <= 185, `${width}: proportional headers ${geometry.headers}`);
      assert.ok(geometry.products.every((size) => size >= 22), `${width}: readable products`);
      if (count === 2) assert.ok(geometry.products.every((size) => size >= 30), 'two orders use larger readable product text');
      assert.equal(geometry.footer, 30);
      assert.ok(geometry.pendingSize >= 44, 'pending count stays prominent at TV distance');
      assert.equal(geometry.boardBackground, 'rgb(0, 0, 0)', 'lower board uses the logo black');
      assert.equal(geometry.headerBackground, geometry.boardBackground, 'header and lower board use one black');
      assert.equal(geometry.headingColor, 'rgb(255, 255, 255)', 'header remains readable on black');
    }
  } finally {
    await browser.close();
  }
});

test('TV hides cached tickets on an unauthorized or revoked queue response', () => {
  for (const status of [401, 403]) {
    const html = view({ query: { data: [order('private')], isError: true, error: { status } } }).render('KitchenTvPage');
    assert.ok(!html.includes('CMD-private'));
    assert.ok(!html.includes('Burger doble'));
    assert.match(html, /data-testid="kitchen-login-shell"/);
    assert.match(html, /\/brand\/sidebar-logo\.png/);
    assert.doesNotMatch(html, /<a\b|<button\b|<form\b|<h[1-6]\b|<p\b/);
  }
});

test('connection diagnostics stay screen-reader-only; staff can activate blocked audio', () => {
  for (const audioStatus of ['checking', 'ready', 'blocked', 'unavailable']) {
    const html = view({ audioStatus }).render('KitchenTvPage');
    assert.match(html, /Sonido/);
    assert.match(html, /<p class="diagnostic sr-only">Conexion:/);
    assert.match(html, new RegExp(`<p class="diagnostic sr-only" data-testid="kitchen-audio-status" data-audio-state="${audioStatus}">Sonido:`));
    assert.equal(html.includes('Habilitar sonido'), false);
    assert.equal((html.match(/<button/g) ?? []).length, Number(audioStatus === 'blocked' || audioStatus === 'checking'));
    assert.equal(html.includes('Activar sonido'), audioStatus === 'blocked' || audioStatus === 'checking');
  }
  const unavailable = view({ audioStatus: 'blocked', query: { data: undefined, isError: true } }).render('KitchenTvPage');
  assert.doesNotMatch(unavailable, /Activar sonido/);
});

test('initial failure is not an empty kitchen, and stale snapshots remain visible with warning', () => {
  const failed = view({ query: { data: undefined, isError: true, isStaleData: true } });
  const failureHtml = failed.render('KitchenTvPage');
  assert.match(failureHtml, /role="alert"/);
  assert.ok(!failureHtml.includes('Cocina al dia'));
  const stale = view({ query: { data: [order('stale')], isStaleData: true, isError: true } });
  const html = stale.render('KitchenTvPage');
  assert.ok(html.includes('data-order-id="stale"'));
  assert.match(html, /desactualizad|actualizar/i);
  assert.match(html, /<footer[^>]*data-testid="kitchen-page-status"[^>]*>[\s\S]*role="alert"[\s\S]*Vista desactualizada/,
    'a stale warning must use the reserved footer, never shrink/remount the working cards');
});

test('paid panel uses the shared hook and passes exact server revision for all types', () => {
  const screen = view({ query: { data: [order('unpaid'), ...['DINE_IN', 'COUNTER', 'TAKEAWAY', 'DELIVERY']
    .map((type, i) => order(String(i), 'PAID', type))] } });
  const html = screen.render('PaidPendingServicePanel');
  assert.ok(html.includes('Pagadas pendientes de servir'));
  assert.ok(!html.includes('CMD-unpaid'));
  assert.equal(screen.queueCalls(), 1);
  assert.deepEqual(screen.serveProps.map(({ orderId, expectedRevision }) => ({ orderId, expectedRevision })),
    ['0', '1', '2', '3'].map((orderId) => ({ orderId, expectedRevision: 7 })));
  for (const text of ['SECRET_CUSTOMER', 'SECRET_PHONE', '999999']) assert.ok(!html.includes(text));
});

test('paid panel does not offer mutations based on stale queue data', () => {
  const screen = view({ query: { data: [order('paid', 'PAID')], isStaleData: true, isError: true } });
  assert.match(screen.render('PaidPendingServicePanel'), /role="alert"/);
  assert.equal(screen.serveProps[0].disabled, true);
});

test('takeaway kitchen ticket displays customer and assigned waiter with packing instruction', () => {
  const html = view({ query: { data: [{ ...order('takeaway', 'OPEN', 'TAKEAWAY'), customerName: 'Cliente Mostrador', assignedWaiter: { fullName: 'Ana Operadora' } }] } }).render('KitchenTvPage');
  assert.match(html, />Cliente Mostrador<\/h2>/);
  assert.match(html, /Mesero: Ana Operadora/);
  assert.match(html, /Para empacar/);
  assert.doesNotMatch(html, /hidden[^>]*>Mesero: Ana Operadora/);
});

test('canonical Cocina checks and recovers without falling back to the private queue', () => {
  const loading = view({ user: null });
  assert.match(loading.render('KitchenDevicePage'), /Consultando la cola de cocina/);
  assert.equal(loading.queueCalls(), 0);
  const unavailable = view({ device: { state: 'unavailable' }, query: { data: [order('operator')] } });
  const html = unavailable.render('KitchenDevicePage');
  assert.match(html, /Reintentando automáticamente/);
  assert.doesNotMatch(html, /Burger doble|vincular|kitchen-login-shell/);
  assert.equal(unavailable.queueCalls(), 0);
});

test('public board keeps culinary details and safe table numbers without showing opaque labels', () => {
  const cleanItem = { id: 'opaque-item', quantity: 2, notes: 'sin cebolla',
    modifiersSnapshot: [{ label: 'extra queso' }], product: { name: 'Burger doble' } };
  const ticket = { id: 'opaque-order', type: 'DINE_IN', openedAt: '2026-11-04T12:00:00Z',
    notes: 'sin salsa', table: { label: 'Mesa 1' }, waiterLabel: 'abc123de', items: [cleanItem] };
  const device = { state: 'current', version: 1, continuityKey: 1, cashState: 'OPEN', sessionKey: 'new',
    orders: [ticket, { ...ticket, id: 'next', type: 'COUNTER', table: null, waiterLabel: null,
      counterLabel: 'Mostrador 1234abcd' }],
    timing: { attention: 16, delayed: 21 } };
  const screen = view({ device, user: null, audioStatus: 'blocked' });
  const html = screen.render('KitchenDevicePage');
  for (const text of ['Burger doble', 'Mesa 1', 'Mostrador', 'Activar sonido', 'Vista pública · sin nombres']) {
    assert.ok(html.toLowerCase().includes(text.toLowerCase()), text);
  }
  assert.doesNotMatch(html, /abc123de|1234abcd|Cliente|SERVIDA|vincular|<form/);
  assert.equal(screen.queueCalls(), 0);
});

test('one Cocina route shows real table and waiter only with the authorized staff session', () => {
  const item = { id: 'item', quantity: 2, notes: null, modifiersSnapshot: [], product: { name: 'Hamburguesa' } };
  const privateOrder = { ...order('staff', 'OPEN', 'DINE_IN'), table: { label: 'Terraza 12' },
    assignedWaiter: { fullName: 'Ana Operadora' }, items: [item] };
  const publicOrder = { ...order('anonymous', 'OPEN', 'DINE_IN'), table: { label: 'Mesa abcd9870' },
    waiterLabel: '1234abcd', items: [item] };
  const device = { state: 'current', version: 1, continuityKey: 1, cashState: 'OPEN', sessionKey: 'new',
    orders: [publicOrder], timing: { attention: 20, delayed: 25 } };
  const anon = view({ user: null, device, query: { data: [privateOrder] } });
  const limited = anon.render('KitchenUnifiedPage');
  assert.match(limited, /Mesa \(ver con sesión\)/);
  assert.doesNotMatch(limited, /abcd9870|1234abcd/);
  assert.ok(limited.includes('href="/login?cocina=1"'));
  assert.doesNotMatch(limited, /Terraza 12|Ana Operadora/);
  assert.equal(anon.queueCalls(), 0);
  const recovering = view({ user: null, bootstrapUnavailable: true, device, query: { data: [privateOrder] } });
  const fallback = recovering.render('KitchenUnifiedPage');
  assert.match(fallback, /No pudimos verificar la sesión/);
  assert.match(fallback, /Volver a verificar/);
  assert.match(fallback, /Mesa \(ver con sesión\)/);
  assert.doesNotMatch(fallback, /Terraza 12|Ana Operadora|cocina=1/);
  assert.equal(recovering.queueCalls(), 0);
  const auth = view({ user: actor, device, query: { data: [privateOrder] } });
  const full = auth.render('KitchenUnifiedPage');
  assert.match(full, /Terraza 12/);
  assert.match(full, /Mesero: Ana Operadora/);
  assert.doesNotMatch(full, /Mesa abcd9870|Mesero: 1234abcd/);
  assert.ok(!full.includes('/login?cocina=1'));
  assert.equal(auth.queueCalls(), 1);
  const waiter = view({ user: { ...actor, roles: ['waiter'] }, device, query: { data: [privateOrder] } });
  assert.doesNotMatch(waiter.render('KitchenUnifiedPage'), /Terraza 12|Ana Operadora/);
  assert.equal(waiter.queueCalls(), 0);
});

test('Cocina login returns only authorized staff to the fixed board path', () => {
  const { kitchenStaffLoginDestination } = view().load('kitchen-queue.ts');
  assert.equal(kitchenStaffLoginDestination(actor, '?cocina=1'), '/cocina');
  for (const search of ['', '?cocina=0', '?cocina=1&cocina=1', '?cocina=https%3A%2F%2Fexample.invalid', '?next=%2Fcocina']) {
    assert.equal(kitchenStaffLoginDestination(actor, search), null);
  }
  for (const user of [null, { ...actor, permissions: [] }, { ...actor, roles: ['waiter'] }]) {
    assert.equal(kitchenStaffLoginDestination(user, '?cocina=1'), null);
  }
});

test('closed, ambiguous and disconnected device layouts contain no stale orders or false empty queue', () => {
  for (const [state, message] of [['current', /Caja cerrada/], ['ambiguous', /más de una caja/],
    ['changing', /caja activa está cambiando/], ['unavailable', /No se pudo confirmar la cola/]]) {
    const device = { state, cashState: 'CLOSED', sessionKey: null, orders: [] };
    const screen = view({ device, query: { data: [order('old')] } });
    const html = screen.render('KitchenDevicePage');
    assert.match(html, message);
    assert.doesNotMatch(html, /Burger doble|Sin comandas pendientes/);
    assert.equal(screen.queueCalls(), 0);
  }
});


test('settings show an admin the direct kitchen link without pairing controls or secret parameters', () => {
  const admin = { sub: 'admin', roles: ['admin'], permissions: ['settings.update'] };
  const render = (options) => view(options).render('../settings/KitchenDeviceSettingsPanel', 'KitchenDeviceSettingsPanel');
  for (const options of [
    { user: null }, { user: { ...admin, roles: ['supervisor'] } },
    { user: { ...admin, permissions: ['settings.read'] } }, { user: admin, loggingOut: true },
  ]) assert.equal(render(options), '');
  const html = render({ user: admin });
  assert.match(html, /href="\/cocina">Abrir pantalla de cocina/);
  assert.doesNotMatch(html, /<button|<form|vincular|Generar|Revocar|\?code=|deviceHash|pairingHash/);
  const settingsPage = path.resolve(root, '../../app/(app)/settings/page.tsx');
  assert.match(readFileSync(settingsPage, 'utf8'), /<KitchenDeviceSettingsPanel \/>/);
});


test('public board does not present opaque table or waiter identifiers as real labels', () => {
  const a = { ...order('public-a', 'OPEN', 'DINE_IN'),
    table: { label: 'Mesa ab01de45' }, waiterLabel: '6a445fd7',
    customerName: 'SECRET_CUSTOMER', assignedWaiter: { fullName: 'SECRET_WAITER' } };
  const b = { ...order('public-b', 'OPEN', 'DINE_IN'), table: { label: 'Mesa 12B' } };
  const screen = view({ user: null, device: { state: 'current', cashState: 'OPEN', orders: [a, b], version: 1, sessionKey: 'test' } });
  const html = screen.render('KitchenUnifiedPage');
  assert.match(html, /Vista pública · sin nombres/);
  assert.match(html, /Mesa \(ver con sesión\)/);
  assert.match(html, /Mesa 12B/);
  assert.match(html, /\/login\?cocina=1/);
  assert.doesNotMatch(html, /ab01de45|6a445fd7|SECRET_(CUSTOMER|WAITER)/);
  assert.equal(screen.queueCalls(), 0);
});

test('authorized kitchen keeps the real table label and assigned waiter', () => {
  const a = { ...order('staff-a', 'OPEN', 'DINE_IN'),
    table: { label: 'Terraza 2' }, assignedWaiter: { fullName: 'Mesera de prueba' } };
  const screen = view({ query: { data: [a] } });
  const html = screen.render('KitchenUnifiedPage');
  assert.match(html, /Terraza 2/);
  assert.match(html, /Mesero: Mesera de prueba/);
  assert.doesNotMatch(html, /Vista pública/);
});
