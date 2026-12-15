import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ts from 'typescript';
import { chromium } from '@playwright/test';

const require = createRequire(import.meta.url);
const hook = path.resolve(import.meta.dirname, '../src/features/kitchen/useKitchenDisplay.ts');
let browser;

// Unit-only DOM fixture: real React, hook, paginator and Chromium layout.
// No production components/CSS, API, database, server or acceptance claims.
function browserModules() {
  const modules = [];
  const ids = new Map();
  function collect(filename) {
    if (ids.has(filename)) return ids.get(filename);
    const id = modules.length;
    ids.set(filename, id);
    modules.push(null);
    const raw = readFileSync(filename, 'utf8');
    const source = filename.endsWith('.module.css') ? 'module.exports = { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) };' : /\.tsx?$/.test(filename) ? ts.transpileModule(raw, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText : raw;
    const dependencies = {};
    const resolve = createRequire(filename);
    for (const [, dependency] of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const local = ['', '.ts', '.tsx'].map(extension => path.resolve(path.dirname(filename), `${dependency}${extension}`)).find(file => existsSync(file));
      dependencies[dependency] = collect(dependency.startsWith('.') && local ? local : resolve.resolve(dependency));
    }
    modules[id] = { source, dependencies };
    return id;
  }
  const entries = {
    React: collect(require.resolve('react')),
    ReactDOM: collect(require.resolve('react-dom')),
    client: collect(require.resolve('react-dom/client')),
    hook: collect(hook),
    display: collect(path.join(path.dirname(hook), 'KitchenTvDisplay.tsx')),
  };
  return `(() => {
    const modules = ${JSON.stringify(modules)}, cache = {};
    function load(id) {
      if (cache[id]) return cache[id].exports;
      const module = cache[id] = { exports: {} };
      const { source, dependencies } = modules[id];
      new Function('require', 'module', 'exports', 'process', source)(
        name => load(dependencies[name]), module, module.exports,
        { env: { NODE_ENV: 'development' } });
      return module.exports;
    }
    window.kitchenUnitModules = Object.fromEntries(
      Object.entries(${JSON.stringify(entries)}).map(([name, id]) => [name, load(id)]));
  })();`;
}

const bundle = browserModules();
before(async () => { browser = await chromium.launch({ headless: true, ...(process.env.KITCHEN_CHROMIUM_EXECUTABLE ? { executablePath: process.env.KITCHEN_CHROMIUM_EXECUTABLE, args:['--no-sandbox'] } : {}) }); });
after(async () => { await browser?.close(); });

async function fixture(t, headerHeight = 100) {
  const context = await browser.newContext({ viewport: { width: 2000, height: 1200 } });
  await context.route('**/*', route => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    try {
      await page.evaluate(() => window.kitchenUnit?.unmount());
      assert.deepEqual(errors, [], 'unit fixture must not fail through browser/runtime errors');
    } finally { await context.close(); }
  });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle });
  await page.evaluate(headerHeight => {
    const { React, ReactDOM, client, hook } = window.kitchenUnitModules;
    let layout;
    function Board({ orders }) {
      layout = hook.useKitchenDisplay(orders);
      return React.createElement('div', {},
        React.createElement('div', { ref: layout.viewportRef,
          style: { width: '1880px', height: '960px', fontSize: '20px' } }),
        React.createElement('div', { ref: layout.measurementRef },
          React.createElement('div', { 'data-measure': 'header', style: { height: `${headerHeight}px` } },
            ...['title', 'detail', 'counter-customer', 'turn', 'destination', 'badge', 'created', 'elapsed'].map(name =>
              React.createElement('span', { key: name, 'data-measure': name }))),
          React.createElement('p', { 'data-measure': 'block',
            style: { margin: 0, fontSize: '20px', lineHeight: '24px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } })));
    }
    const root = client.createRoot(document.getElementById('root'));
    window.kitchenUnit = {
      async render(orders) {
        ReactDOM.flushSync(() => root.render(React.createElement(Board, { orders })));
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))));
        return { ids: layout.cards.map(card => card.order.id), cards: layout.cards.map(card => ({ autoScroll: card.autoScroll, blocks: card.blocks })), capacity: layout.capacity,
          waitingCount: layout.waitingCount, ready: layout.ready, error: layout.error };
      },
      unmount() { ReactDOM.flushSync(() => root.unmount()); },
    };
  }, headerHeight);
  return orders => page.evaluate(orders => window.kitchenUnit.render(orders), orders);
}

function order(id) {
  return {
    id, number: `CMD-${id}`, revision: 1, status: 'OPEN', type: 'DINE_IN', servedAt: null,
    openedAt: '2026-11-04T12:00:00Z', updatedAt: '2026-11-04T12:00:00Z', notes: null,
    table: { label: 'Mesa08' }, assignedWaiter: { fullName: 'Unit Waiter' },
    items: [{ id: `item-${id}`, productId: `product-${id}`, quantity: 1, notes: null,
      modifiersSnapshot: [], product: { name: 'Unit Burger', code: 'UNIT' } }],
  };
}

test('unit hook clears cards and capacity when the last FIFO order leaves', async t => {
  const render = await fixture(t);
  assert.deepEqual((await render([order('first')])).ids, ['first']);
  const empty = await render([]);
  assert.deepEqual(empty.ids, [], 'removed orders must not remain in hook output');
  assert.equal(empty.capacity, 0);
  assert.equal(empty.waitingCount, 0);
  assert.equal(empty.ready, true);
  assert.equal(empty.error, null);
});

test('unit hook marks an initially empty queue ready without waiting for an order', async t => {
  const render = await fixture(t);
  const empty = await render([]);
  assert.equal(empty.ready, true, 'an empty queue is settled, not perpetually loading');
  assert.deepEqual(empty.ids, []);
  assert.equal(empty.capacity, 0);
  assert.equal(empty.waitingCount, 0);
  assert.equal(empty.error, null);
});

test('unit hook reduces capacity for a tall header rather than blanking twelve FIFO orders', async t => {
  const render = await fixture(t, 280);
  const orders = Array.from({ length: 12 }, (_, index) => order(`order-${index}`));
  // Same header/viewport can display eight orders: the geometry is supported.
  const control = await render(orders.slice(0, 8));
  assert.equal(control.error, null);
  assert.equal(control.ids.length, 8);
  const result = await render(orders);
  assert.ok(result.capacity > 0 && result.capacity < 12,
    `expected graceful capacity reduction, got ${JSON.stringify(result)}`);
  assert.equal(result.error, null);
  assert.equal(result.ready, true);
  assert.equal(result.ids.length, result.capacity);
  assert.deepEqual(result.ids, orders.slice(0, result.capacity).map(ticket => ticket.id));
  assert.equal(result.waitingCount, 12 - result.capacity);
});

test('unit hook reduces density for complete notes and never publishes fragments', async t => {
  const render = await fixture(t);
  const orders = Array.from({ length: 12 }, (_, index) => ({ ...order(`order-${index}`), notes: 'Leer la nota completa. '.repeat(50) }));
  const result = await render(orders);
  assert.equal(result.error, null);
  assert.ok(result.capacity < 12 && result.capacity > 0);
  assert.deepEqual(result.ids, orders.slice(0, result.capacity).map(order => order.id));
  assert.ok(result.cards.every(card => !card.autoScroll && card.blocks.at(-1).text === `Nota de comanda: ${orders[0].notes}`));
});

test('unit hook enables automatic reading only for a single oversized whole ticket', async t => {
  const render = await fixture(t);
  const first = { ...order('first'), notes: 'Nota de gran longitud. '.repeat(1000) };
  const result = await render([first, order('next')]);
  assert.equal(result.error, null);
  assert.equal(result.capacity, 1);
  assert.deepEqual(result.ids, ['first']);
  assert.equal(result.cards[0].autoScroll, true);
  assert.equal(result.cards[0].blocks.at(-1).text, `Nota de comanda: ${first.notes}`);
});

async function realDisplay(t, width, height, orders, reducedMotion = 'no-preference') {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
  await context.route('**/*', route => route.abort());
  const page = await context.newPage();
  await page.clock.install();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { assert.deepEqual(errors, []); await context.close(); });
  const fontRoot = path.resolve(import.meta.dirname, '../node_modules');
  const font = file => readFileSync(path.join(fontRoot, file)).toString('base64');
  const css = `
    @font-face { font-family: 'Montserrat'; src: url(data:font/woff2;base64,${font('@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2')}); font-weight: 100 900; }
    @font-face { font-family: Poppins; src: url(data:font/woff2;base64,${font('@fontsource/poppins/files/poppins-latin-800-normal.woff2')}); font-weight: 800; }
    * { box-sizing: border-box; } html, body { margin: 0; } :root { --font-body: Montserrat; --font-heading: Poppins; }
  ` + readFileSync(path.join(path.dirname(hook), 'kitchen-display.module.css'), 'utf8');
  await page.setContent(`<style>${css}</style><main class="board"><header class="boardHeader" style="height:100px">Cocina</header><div id="root" style="display:flex;flex:1;min-height:0"></div></main>`);
  await page.addScriptTag({ content: bundle });
  await page.evaluate(orders => {
    const { React, ReactDOM, client, display } = window.kitchenUnitModules;
    const root = client.createRoot(document.getElementById('root'));
    document.getElementById('root').style.flexDirection = 'column';
    window.kitchenRealRender = orders => ReactDOM.flushSync(() => root.render(React.createElement(display.KitchenTvDisplay, { orders })));
    window.kitchenRealRender(orders);
  }, orders);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.querySelector('[data-testid="kitchen-viewport"]')?.dataset.ready === 'true');
  assert.equal(await page.locator('[role="alert"]').count(), 0);
  return page;
}

test('real customer labels wrap without clipping or leaking contacts and remain aligned with measured headers', async t => {
  const customerName = 'Cliente de prueba con nombre compuesto y apellidos largos';
  const orders = ['COUNTER', 'TAKEAWAY', 'DELIVERY', 'DINE_IN'].map((type, index) => ({
    ...order(String(index)), type, customerName, customerPhone: 'PRIVATE_PHONE', deliveryAddress: 'PRIVATE_ADDRESS',
    notes: 'Salsas aparte',
  }));
  for (const [width, height] of [[1024, 768], [1920, 1080], [3840, 2160]]) {
    const page = await realDisplay(t, width, height, orders);
    const cards = page.locator('[data-testid="kitchen-ticket"]');
    assert.ok(await cards.count() > 0);
    const result = await cards.evaluateAll(cards => cards.map(card => {
      const title = card.querySelector('h2');
      const content = card.querySelector('[data-testid="kitchen-ticket-content"]');
      const timing = card.querySelector('.timing');
      const label = card.querySelector('[data-testid="kitchen-ticket-customer"]');
      const labelRange = document.createRange();
      if (label) labelRange.selectNodeContents(label);
      const lb = label?.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(title);
      const bounds = title.getBoundingClientRect();
      return { id: card.dataset.orderId, title: title.textContent, text: card.textContent,
        label: label?.textContent ?? null,
        labelFits: !lb || [...labelRange.getClientRects()].every(r => r.left >= lb.left - 1 && r.right <= lb.right + 1 && r.bottom <= lb.bottom + 1),
        prominent: parseFloat(getComputedStyle(title).fontSize) > parseFloat(getComputedStyle(timing).fontSize),
        titleFits: [...range.getClientRects()].every(rect => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
          rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1),
        contentFits: content.scrollHeight <= content.clientHeight + 1,
      };
    }));
    assert.deepEqual(result.map(card => card.id), orders.slice(0, result.length).map(order => order.id));
    for (const card of result) {
      assert.equal(card.title, card.id === '3' ? 'Mesa08' : ['Mostrador', 'Para llevar', 'Domicilio'][Number(card.id)] + ' — ' + customerName);
      assert.equal(card.label, null);
      assert.ok(card.prominent && card.titleFits && card.labelFits && card.contentFits, `${width}: ${JSON.stringify(card)}`);
      assert.doesNotMatch(card.text, /Referencia|CMD-|PRIVATE_PHONE|PRIVATE_ADDRESS/);
    }
    await page.evaluate(() => window.kitchenRealRender([]));
    assert.equal(await cards.count(), 0);
  }
});

test('real board fits standard tickets and retains complete FIFO cards with unusually long customer labels', async t => {
  const titleFromRun = id => 'Synthetic kitchen ' +
    id.replace(/\d/g, digit => String.fromCharCode(97 + Number(digit))) + ' COUNTER unpaid';
  const names = ['Cliente de prueba', titleFromRun('kds-51c06fe-051fb3'),
    titleFromRun('run-inventory-retry-51c06fe-20261127054054')];
  for (const [width, height, motion] of [[1920, 1080, 'no-preference'], [3840, 2160, 'no-preference'], [1920, 1080, 'reduce']]) {
    const scenarios = [];
    for (const customerName of names) {
      const orders = Array.from({ length: 12 }, (_, i) => ({
        ...order(String(i)), type: 'COUNTER', customerName, notes: 'Cocinar sin sal.',
        items: [{ ...order(String(i)).items[0], quantity: 2, notes: 'Salsa aparte.' }],
      }));
      const page = await realDisplay(t, width, height, orders, motion);
      const board = page.getByTestId('kitchen-page');
      const cards = await board.getByTestId('kitchen-ticket').evaluateAll(nodes => nodes.map(node => {
        const title = node.querySelector('h2');
        const body = node.querySelector('[data-testid="kitchen-ticket-content"]');
        const label = node.querySelector('[data-testid="kitchen-ticket-customer"]');
        return { id: node.dataset.orderId, title: title.textContent, label: label?.textContent, top: node.offsetTop,
          header: node.querySelector('header').getBoundingClientRect().height,
          clipped: body.scrollHeight > body.clientHeight + 1 };
      }));
      assert.ok(cards.length > 0);
      assert.deepEqual(cards.map(card => card.id), orders.slice(0, cards.length).map(item => item.id));
      assert.ok(cards.every(card => card.title === ('Mostrador — ' + customerName) && card.label === undefined && !card.clipped));
      scenarios.push({ capacity: cards.length, rows: new Set(cards.map(card => card.top)).size, header: cards[0].header });
    }
    t.diagnostic(JSON.stringify({ width, height, motion, scenarios }));
    assert.ok(scenarios[0].rows > 1, 'standard content must fit more than one row');
    assert.ok(scenarios[2].capacity > 3, 'try wider/shorter arrangements before discarding a complete FIFO ticket');
  }
});

test('real component/CSS fits whole cards at 1080p and 4K, labels packing and preserves FIFO on service', async t => {
  for (const [width, height] of [[1920, 1080], [3840, 2160]]) {
    const orders = Array.from({ length: 12 }, (_, i) => ({ ...order(String(i)), type: i % 3 === 0 ? 'DINE_IN' : i % 3 === 1 ? 'TAKEAWAY' : 'DELIVERY',
      notes: 'Salsas aparte. Sin cebolla. Verificar preparación. '.repeat(5) }));
    const page = await realDisplay(t, width, height, orders);
    const before = await page.evaluate(() => {
      const board = document.querySelector('[data-testid="kitchen-page"]');
      return { capacity: Number(board.dataset.capacity), cards: [...board.querySelectorAll('[data-order-id]')].map(card => {
        const content = card.querySelector('[data-testid="kitchen-ticket-content"]');
        const box = card.getBoundingClientRect();
        return { id: card.dataset.orderId, service: card.dataset.service, accent: getComputedStyle(card).getPropertyValue('--ticket-accent').trim(),
          scroll: card.dataset.autoScroll, clipped: content.scrollHeight > content.clientHeight + 1, width: box.width, height: box.height,
          note: card.querySelector('[data-kind="note"]')?.textContent };
      }) };
    });
    assert.ok(before.capacity > 0 && before.capacity < 12);
    assert.deepEqual(before.cards.map(card => card.id), orders.slice(0, before.capacity).map(order => order.id));
    assert.ok(before.cards.every(card => card.scroll === 'false' && !card.clipped && card.note.includes('Salsas aparte.')));
    assert.ok(before.cards.every(card => Math.abs(card.width - before.cards[0].width) < 1 && Math.abs(card.height - before.cards[0].height) < 1));
    assert.equal(before.cards[0].service, 'table');
    if (before.cards.length > 2) { assert.equal(before.cards[1].accent, before.cards[2].accent); assert.notEqual(before.cards[0].accent, before.cards[1].accent); }
    assert.equal(await page.locator('[data-parts], [data-testid="kitchen-ticket-part"]').count(), 0);
    await page.evaluate(orders => window.kitchenRealRender(orders), orders.slice(1));
    await page.waitForFunction(() => document.querySelector('[data-testid="kitchen-ticket"]')?.dataset.orderId === '1');
    assert.equal(await page.locator('[data-position="1"] .badge').textContent(), 'LÍDER');
    await page.screenshot({ path: `/tmp/kds-whole-cards-${width}.png`, fullPage: true });
  }
});

test('exceptional reading reaches the last line, pauses, loops and survives changed content without resetting', async t => {
  for (const motion of ['no-preference', 'reduce']) {
    const first = { ...order('long'), notes: 'Leer toda esta instrucción sin omitir caracteres. '.repeat(60) };
    const page = await realDisplay(t, 1920, 1080, [first, order('next')], motion);
    const card = page.locator('[data-testid="kitchen-ticket"]');
    assert.equal(await card.count(), 1);
    assert.equal(await card.getAttribute('data-auto-scroll'), 'true');
    const header = await card.locator('header').boundingBox();
    const content = card.locator('[data-testid="kitchen-ticket-content"]');
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    await page.clock.runFor(8000);
    assert.ok(await content.evaluate(node => node.scrollTop) > 0);
    const before = await content.evaluate(node => node.scrollTop);
    first.notes += ' Última instrucción: verificar todo.';
    await page.evaluate(orders => window.kitchenRealRender(orders), [first, order('next')]);
    await page.clock.runFor(200);
    assert.ok(await content.evaluate(node => node.scrollTop) >= before);
    assert.deepEqual(await card.locator('header').boundingBox(), header);
    assert.equal(await card.locator(`[data-source-id="long:note"]`).textContent(), `Nota de comanda: ${first.notes}`);
    const metrics = await content.evaluate(node => ({ max: node.scrollHeight - node.clientHeight, top: node.scrollTop }));
    const remaining = metrics.max - metrics.top;
    const duration = motion === 'reduce' ? Math.ceil(remaining / 28) * 2000 + 1000 : remaining / 0.018 + 1000;
    await page.clock.runFor(Math.ceil(duration));
    const end = await content.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight, lastLineVisible: (() => {
      const text = node.lastElementChild.firstChild;
      const range = document.createRange(); range.setStart(text, Math.max(0, text.length - 10)); range.setEnd(text, text.length);
      const line = range.getBoundingClientRect(), body = node.getBoundingClientRect();
      return line.top >= body.top - 1 && line.bottom <= body.bottom + 1;
    })() }));
    assert.ok(end.top >= end.max - 2, JSON.stringify(end));
    assert.ok(end.lastLineVisible);
    await page.clock.runFor(2500);
    assert.equal(await content.evaluate(node => node.scrollTop), end.top, 'bottom reading pause');
    await page.clock.runFor(5000);
    assert.ok(await content.evaluate(node => node.scrollTop) < end.top, 'returns to the beginning');
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.clock.runFor(200);
    assert.equal(await card.count(), 1);
    assert.equal(await page.locator('[role="alert"]').count(), 0);
  }
});

test('live preparation timer changes status at 20 and 25 minutes without reordering or clipping', async t => {
  const start = '2026-11-04T12:00:00Z';
  const orders = [
    { ...order('first'), kitchenPendingSince: start },
    { ...order('next'), kitchenPendingSince: '2026-11-04T12:10:00Z' },
  ];
  for (const [width,height] of [[1024,768],[1920,1080],[3840,2160]]) {
    const page = await realDisplay(t,width,height,orders);
    const timer = page.locator('[data-order-id="first"] [data-testid="kitchen-timing"]');
    for (const [minutes,state,label] of [[19,'normal','NORMAL'],[20,'attention','ATENCIÓN'],[25,'delayed','RETRASO'],[37,'delayed','RETRASO']]) {
      await page.clock.setSystemTime(new Date(Date.parse(start)+minutes*60000));
      await page.clock.runFor(1100);
      await page.waitForFunction(({state,label,minutes}) => {
        const element = document.querySelector('[data-order-id="first"] [data-testid="kitchen-timing"]');
        return element?.dataset.timing === state && element.textContent === label+' · '+minutes+' min';
      },{state,label,minutes});
      assert.equal(await timer.textContent(), label+' · '+minutes+' min');
      assert.ok(await timer.evaluate(el => {
        const box=el.getBoundingClientRect(),r=document.createRange();r.selectNodeContents(el);
        return [...r.getClientRects()].every(x=>x.left>=box.left-1&&x.right<=box.right+1&&x.top>=box.top-1&&x.bottom<=box.bottom+1);
      }), 'timing text must remain inside its visible box');
      assert.deepEqual(await page.getByTestId('kitchen-ticket').evaluateAll(nodes=>nodes.map(n=>n.dataset.orderId)), ['first','next']);
    }
    await page.evaluate(() => window.kitchenRealRender([]));
    assert.equal(await page.getByTestId('kitchen-ticket').count(),0);
  }
});

test('approved four-card Cocina design fits at 1080p and 4K, with quick chips in one row', async t => {
  const modes=['TAKEAWAY','DINE_IN','DELIVERY','COUNTER'];
  const notes=['sin cebolla · sin papitas · para llevar · cortar por la mitad','sin salsa · extra queso','sin papitas · primero bebidas · pan tostado','sin papitas · sin cebolla · cortar por la mitad'];
  const orders=modes.map((type,i)=>({...order(String(i)),type,
    table:type==='DINE_IN'?{label:'Mesa #3'}:null,
    counterCustomerLabel:type==='DINE_IN'?undefined:'Andrés',
    assignedWaiter:type==='DINE_IN'?{fullName:'Andrés'}:null,
    notes:notes[i], items:[{...order(String(i)).items[0],quantity:i===3?2:1,product:{name:'Hamburguesa 2x1 🍔'}},...(i===1?[{...order('extra').items[0],product:{name:'DOBLE TODO 🍔'}}]:[])]
  }));
  for (const [width,height] of [[1920,1080],[3840,2160]]) {
    const page=await realDisplay(t,width,height,orders);
    const cards=page.getByTestId('kitchen-ticket');
    assert.equal(await cards.count(),4);
    const actual=await cards.evaluateAll(nodes=>nodes.map(node=>{
      const chips=[...node.querySelectorAll('[data-kind="quick"] > span')];
      const box=node.querySelector('[data-testid="kitchen-ticket-content"]');
      return {title:node.querySelector('h2').textContent,service:node.querySelector('.destination').textContent,
        chips:chips.map(c=>c.textContent),oneRow:new Set(chips.map(c=>Math.round(c.getBoundingClientRect().top))).size===1,
        noClip:box.scrollHeight<=box.clientHeight+1, note:node.querySelector('[data-kind="note"]')?.textContent, text:node.textContent};
    }));
    assert.deepEqual(actual.map(x=>x.title),['Para llevar — Andrés','Mesa #3','Domicilio — Andrés','Mostrador — Andrés']);
    assert.deepEqual(actual.map(x=>x.service),['Para llevar','En mesa','Domicilio','Venta directa']);
    assert.deepEqual(actual.map(x=>x.chips),[['Sin cebolla','Sin papitas','Para llevar'],['Sin salsa','Extra queso'],['Sin papitas','Primero bebidas'],['Sin papitas','Sin cebolla']]);
    assert.ok(actual.every(x=>x.oneRow&&x.noClip&&!x.text.includes('Cliente:')));
    assert.match(actual[0].note,/cortar por la mitad/);
    assert.equal(await page.getByTestId('kitchen-page').getAttribute('data-columns'),'2');
    assert.equal(await page.getByTestId('kitchen-page').getAttribute('data-rows'),'2');
    if(process.env.KITCHEN_EVIDENCE_DIR)await page.screenshot({path:process.env.KITCHEN_EVIDENCE_DIR+'/approved-board-'+width+'.png'});
  }
});
