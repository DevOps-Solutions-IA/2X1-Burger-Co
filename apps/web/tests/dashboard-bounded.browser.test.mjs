import { after, before, test } from 'node:test';
import { chromium, expect } from '@playwright/test';

const port = process.env.DASHBOARD_BOUNDED_TEST_PORT;
if (port && (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535 || ['3301','3340','3355','3356'].includes(port))) {
  throw new Error('Use a dedicated isolated loopback frontend');
}
const origin = 'http://127.0.0.1:' + port;
let browser;
before(async () => { if (port) browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

for (const width of [320, 360, 390, 430, 768, 1440]) {
  for (const count of [0, 5, 10, 200]) {
    test('bounded dashboard lists ' + width + 'px with ' + count + ' movements', { skip: !port }, async (t) => {
      const context = await browser.newContext({ viewport: { width, height: 844 }, locale: 'es-CO', timezoneId: 'America/Bogota', hasTouch: width < 768, serviceWorkers: 'block' });
      t.after(() => context.close());
      const movements = Array.from({length: count}, (_, i) => ({
        id: 'movement-' + i, type: 'SALE', quantity: '-2', occurredAt: '2026-12-05T17:36:00.000Z',
        ingredient: {name: i === 0 ? 'Centurion cheddar PriceSmart 2,27 kg — tajada de nombre excepcionalmente largo' : 'Insumo de prueba ' + i},
      }));
      const sellers = Array.from({length: count ? 20 : 0}, (_, i) => ({productName: 'Producto de prueba ' + i, quantity: 2, total: 30000}));
      const fixtures = {
        '/auth/refresh': {accessToken: 'fixture-only'},
        '/auth/me': {sub: 'qa', email: 'qa@example.invalid', fullName: 'QA visual', roles: ['admin'], permissions: ['inventory.read','reports.read','sales.read','cash.read']},
        '/reports/operational': {journey:{status:'ABIERTA'},cash:{expectedAmount:0},sales:{total:0,count:0,itemsSold:0,bestSellers:sellers,byProduct:[]},expenses:{total:0,count:0},metrics:{netProfit:0},replenishment:{},operations:{activeOrdersCount:0,occupiedTablesCount:0}},
        '/cash-register/current': {openingAmount:0},
      };
      const requestedLimits = [];
      const unexpected = [];
      await context.route('**/*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin) { unexpected.push(url.origin); return route.abort(); }
        if (!url.pathname.startsWith('/api/')) return req.method() === 'GET' ? route.continue() : route.abort();
        const path = url.pathname.slice(4);
        if (req.method() !== 'GET' && path !== '/auth/refresh') { unexpected.push(req.method()+' '+path); return route.abort(); }
        if (path === '/inventory/movements') {
          const limit = Number(url.searchParams.get('limit') ?? 200);
          requestedLimits.push(limit);
          return route.fulfill({json:movements.slice(0,limit)});
        }
        return route.fulfill({json:fixtures[path] ?? []});
      });
      const page = await context.newPage();
      await page.goto(origin + '/dashboard');
      const list = page.getByRole('region', {name:'Ultimos movimientos de inventario'});
      await expect(list).toBeVisible({timeout:30000});
      if (count) await expect(list.getByText(/Centurion cheddar/)).toBeVisible();
      else await expect(list.getByText('Aún no hay movimientos en esta jornada')).toBeVisible();
      expect(requestedLimits.length).toBeGreaterThan(0);
      expect(requestedLimits.every(n=>n===50)).toBeTruthy();
      await expect(page.getByRole('link',{name:'Ver historial de inventario'})).toHaveAttribute('href','/inventory');
      const rendered = await list.locator(':scope > div').count();
      if (count) expect(rendered).toBe(Math.min(count,50));
      for (const region of [list,page.getByRole('region',{name:'Productos mas vendidos'})]) {
        const geometry = await region.evaluate(el=>({height:el.clientHeight,scrollHeight:el.scrollHeight,width:el.clientWidth,scrollWidth:el.scrollWidth,overflow:getComputedStyle(el).overflowY}));
        expect(geometry.height).toBeLessThanOrEqual(353);
        expect(geometry.overflow).toBe('auto');
        expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width+1);
        if (count>=10) {
          expect(geometry.scrollHeight).toBeGreaterThan(geometry.height);
          const scrolled = await region.evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop;});
          expect(scrolled).toBeGreaterThan(0);
        }
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1)).toBeTruthy();
      expect(unexpected).toEqual([]);
    });
  }
}
