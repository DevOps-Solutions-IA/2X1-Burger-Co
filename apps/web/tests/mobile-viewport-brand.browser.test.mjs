import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
const port=process.env.MOBILE_VIEWPORT_TEST_PORT;
if(port && (!/^\d+$/.test(port)||Number(port)<1024||Number(port)>65535||['3301','3340','3355','3356'].includes(port))) throw Error('Dedicated loopback frontend required');
const origin=`http://127.0.0.1:${port}`;
let browser;
before(async()=>{if(port)browser=await chromium.launch()});
after(async()=>{await browser?.close()});
const perms=['auth.me','sales.read','orders.read','orders.create','orders.update','orders.checkout','cash.read','reports.read','inventory.read','products.read','ingredients.read','tables.read','settings.read','delivery.read','delivery.update'];
const alerts=Array.from({length:193},(_,i)=>({productId:`p-${i}`,productName:`Producto de prueba ${i}`,name:`Producto de prueba ${i}`,currentStock:0,stockMin:10}));
const mov=Array.from({length:50},(_,i)=>({id:`m-${i}`,type:'SALE',quantity:'-1',occurredAt:'2026-12-05T17:36:00.000Z',ingredient:{name:`Insumo ${i}`}}));
const report={journey:{status:'ABIERTA'},cash:{expectedAmount:0},sales:{total:0,count:0,itemsSold:0,bestSellers:[],byProduct:[]},expenses:{total:0,count:0},metrics:{netProfit:0},replenishment:{productOutOfStock:alerts},operations:{activeOrdersCount:0,occupiedTablesCount:0}};
const stockFixtures=Array.from({length:24},(_,i)=>({id:'stock-'+i,itemType:'PRODUCT',code:'QA-'+i,name:'Producto con nombre extenso para prueba '+i,categoryName:'Bebidas',unitName:'Unidad',unitCode:'und',currentStock:0,stockMin:5,stockMax:20,status:'OUT_OF_STOCK',updatedAt:'2026-12-08T12:00:00Z'}));
const longLists={
 '/inventory/stock':{items:stockFixtures,metrics:{totalItems:24,productsCount:24,ingredientsCount:0,lowStockCount:0,criticalStockCount:0,outOfStockCount:24,adjustmentsToday:0}},
 '/inventory/reorder-suggestions':{alerts:stockFixtures.map(x=>({...x,severity:x.status,daysOfCoverage:0,suggestedQuantity:10,supplier:null})),groupedBySupplier:[]},
 '/inventory/stock-counts/preview':{scope:'CRITICAL',items:stockFixtures.map(x=>({...x,expectedStock:0}))},
 '/inventory/stock-counts':stockFixtures.map(x=>({id:x.id,scope:'ALL',createdAt:x.updatedAt,items:[{id:x.id}]})),
 '/cash-register/history':stockFixtures.map(x=>({id:x.id,openedAt:x.updatedAt,status:'CLOSED',openingAmount:10000,closingAmount:58000,expectedAmount:58000,difference:0})),
 '/sales':stockFixtures.map(x=>({id:x.id,number:x.code,status:'PAID',soldAt:x.updatedAt,channel:'MOSTRADOR',total:48000,subtotal:48000,items:[{quantity:1,unitPrice:48000,totalPrice:48000,product:{name:x.name}}]})),
 '/products':stockFixtures.map(x=>({...x,kind:'DIRECT_STOCK',brand:'COCA_COLA',isActive:true,requiresBundle:false,salePrice:1234567,costPrice:987654,categoryId:'category',unitId:'unit',category:{name:x.categoryName}})),
};
async function createPage(t,width,height,role,extra={}){const ctx=await browser.newContext({viewport:{width,height},screen:{width,height},isMobile:true,hasTouch:true,deviceScaleFactor:2,locale:'es-CO',serviceWorkers:'block'});t.after(()=>ctx.close());await ctx.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(!u.pathname.startsWith('/api/'))return r.continue();const path=u.pathname.slice(4);if(Object.hasOwn(extra,path))return r.fulfill({json:extra[path]});if(path==='/auth/refresh')return r.fulfill({json:{accessToken:'fixture-only'}});if(path==='/auth/me')return r.fulfill({json:{sub:'qa',email:'qa@example.invalid',fullName:'QA móvil',roles:[role],permissions:perms}});if(path==='/reports/operational')return r.fulfill({json:report});if(path==='/inventory/movements')return r.fulfill({json:mov});if(path==='/cash-register/current')return r.fulfill({json:{id:'qa-cash',openingAmount:0}});if(path.includes('kitchen/queue'))return r.fulfill({json:{items:[],total:0,page:1,limit:10000,snapshotComplete:true}});if(r.request().method()!=='GET'&&!path.startsWith('/catalog/availability'))return r.abort();return r.fulfill({json:[]})});return ctx.newPage()}
async function geometry(page){return page.evaluate(()=>{const d=document.documentElement,s=document.scrollingElement;const inputs=[...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea')].filter(x=>x.getClientRects().length&&!x.disabled);return {w:innerWidth,sw:d.scrollWidth,scale:visualViewport?.scale,minFont:Math.min(100,...inputs.map(x=>parseFloat(getComputedStyle(x).fontSize))),overscroll:getComputedStyle(d).overscrollBehaviorY,scrollHeight:s.scrollHeight,clientHeight:s.clientHeight}})}
for(const [width,height] of [[320,568],[390,844],[430,932],[844,390]]){
 for(const [path,role,selector] of [['/dashboard','admin','[data-testid="dashboard-page"]'],['/pos','admin','[data-testid="app-main"]'],['/waiter','waiter','[data-testid="waiter-open-takeaway"]'],['/delivery','delivery','main']]){
 test(`${path} stable mobile geometry ${width}x${height}`,{skip:!port},async t=>{const p=await createPage(t,width,height,role);await p.goto(origin+path);await expect(p.locator(selector).first()).toBeVisible({timeout:30000});const meta=await p.locator('meta[name=viewport]').getAttribute('content');assert.match(meta,/width=device-width/);assert.match(meta,/initial-scale=1/);assert.doesNotMatch(meta,/maximum-scale|user-scalable=no/);const g=await geometry(p);assert.equal(g.w,width);assert.ok(g.sw<=width+1,JSON.stringify(g));assert.ok(Math.abs(g.scale-1)<0.02,JSON.stringify(g));assert.ok(g.minFont>=16,JSON.stringify(g));assert.equal(g.overscroll,'none');assert.ok(g.scrollHeight<=g.clientHeight+1,JSON.stringify(g));await p.evaluate(()=>scrollTo(0,100000));assert.equal(await p.evaluate(()=>scrollY),0);const surface=p.locator(path==='/waiter'||path==='/delivery'?'.role-scroll':'.operational-scroll');await expect(surface).toBeVisible();assert.equal(await surface.evaluate(n=>getComputedStyle(n).overflowY),'auto');if(role==='admin'){const header=p.getByTestId('operational-header');await expect(header).toBeVisible();const initial=await header.boundingBox();const colors=await header.evaluate(n=>({header:getComputedStyle(n).backgroundColor,frame:getComputedStyle(n.closest('.operational-frame')).backgroundColor,containsScroll:n.contains(document.querySelector('.operational-scroll')),insideScroll:document.querySelector('.operational-scroll').contains(n)}));assert.deepEqual(colors,{header:'rgb(0, 0, 0)',frame:'rgb(0, 0, 0)',containsScroll:false,insideScroll:false});await surface.evaluate(n=>{n.scrollTop=n.scrollHeight});const final=await header.boundingBox();assert.ok(Math.abs(initial.y-final.y)<=1);assert.ok(Math.abs(initial.height-final.height)<=1);assert.equal(await p.evaluate(()=>scrollY),0);await surface.evaluate(n=>{n.scrollTop=0});}if(path==='/dashboard'){await expect(p.getByTestId('attention-card-product')).toHaveCount(193);for(const list of await p.locator('.dashboard-bounded-list').all()){const x=await list.evaluate(n=>({h:n.clientHeight,sh:n.scrollHeight,overflow:getComputedStyle(n).overflowY}));assert.ok(x.h<=353,JSON.stringify(x));assert.equal(x.overflow,'auto')}const bottom=await surface.evaluate(n=>{n.scrollTop=n.scrollHeight;return {y:scrollY,top:n.scrollTop,max:n.scrollHeight-n.clientHeight,card:document.querySelector('[data-testid=dashboard-page]').getBoundingClientRect().bottom,edge:n.getBoundingClientRect().bottom}});assert.equal(bottom.y,0);assert.ok(bottom.top>0);assert.ok(Math.abs(bottom.top-bottom.max)<=1);assert.ok(Math.abs(bottom.card-bottom.edge)<=12,JSON.stringify(bottom));}})
 }
}
for(const [path,manifest] of [['/login','/manifest.webmanifest'],['/waiter/login','/pwa/waiter.webmanifest'],['/delivery/login','/pwa/delivery.webmanifest']]){
 test(`${path} branded iOS icon and install identity`,{skip:!port},async t=>{const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});t.after(()=>ctx.close());await ctx.route('**/api/auth/refresh',r=>r.fulfill({status:401,json:{message:'No session'}}));const p=await ctx.newPage();await p.goto(origin+path);await expect(p.locator('input').first()).toBeVisible();await expect(p.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href','/apple-touch-icon.png');await expect(p.locator('link[rel="manifest"]')).toHaveAttribute('href',manifest);const image=await p.request.get(origin+'/apple-touch-icon.png');assert.equal(image.status(),200);const png=await image.body();assert.equal(png.readUInt32BE(16),180);assert.equal(png.readUInt32BE(20),180);const data=await (await p.request.get(origin+manifest)).json();assert.ok(data.icons.some(i=>i.purpose==='any'));assert.ok(data.icons.some(i=>i.purpose==='maskable'));assert.ok(data.start_url.startsWith(data.scope));const g=await geometry(p);assert.ok(g.minFont>=16);assert.ok(g.sw<=391);assert.equal(await p.locator('meta[name=theme-color]').getAttribute('content'),'#000000');assert.equal(await p.locator('html').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(0, 0, 0)');assert.ok(g.scrollHeight<=g.clientHeight+1);const form=await p.locator('form').boundingBox();assert.ok(form.y>=0&&form.y+form.height<=844,JSON.stringify(form));})
}

for(const width of [320,375,390,430,1440]) {
 test(`compact centered role shortcuts ${width}px`,{skip:!port},async t=>{const ctx=await browser.newContext({viewport:{width,height:844},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block'});t.after(()=>ctx.close());await ctx.route('**/api/auth/refresh',r=>r.fulfill({status:401,json:{message:'No session'}}));const p=await ctx.newPage();await p.goto(origin+'/login');const nav=p.getByRole('navigation',{name:'Otros accesos'});const a=nav.getByRole('link',{name:'Acceso para meseros'});const b=nav.getByRole('link',{name:'Acceso para domiciliarios'});await expect(a).toHaveText('Meseros');await expect(b).toHaveText('Domiciliarios');await expect(a).toHaveAttribute('href','/waiter/login');await expect(b).toHaveAttribute('href','/delivery/login');for(const link of [a,b]){await expect(link.locator('svg[aria-hidden=true]')).toHaveCount(1);assert.ok(await link.evaluate(n=>n.scrollWidth<=n.clientWidth+1));const box=await link.boundingBox();assert.ok(box.height>=44);assert.ok(box.x>=0&&box.x+box.width<=width+1);}const x=await a.boundingBox(),y=await b.boundingBox();assert.ok(Math.abs(x.y-y.y)<=1);assert.ok(Math.abs(x.width-y.width)<=1);assert.ok(Math.abs(x.height-y.height)<=1);await a.click();await expect(p).toHaveURL(/\/waiter\/login$/);await p.goto(origin+'/login');await b.click();await expect(p).toHaveURL(/\/delivery\/login$/);});
}


for(const [width,height] of [[320,568],[390,844],[430,932],[844,390]]) {
 test(`cash and inventory keep bounded, reachable lists at ${width}x${height}`,{skip:!port},async t=>{
  const p=await createPage(t,width,height,'admin',longLists);
  for(const [path,labels] of [
   ['/cash',['Historial de jornadas de caja','Ventas de la jornada']],
   ['/inventory',['Stock crítico','Resumen de existencias','Conteo rápido de inventario','Historial de conteos de inventario','Movimientos de inventario','Compra sugerida de inventario']]
  ]){
   await p.goto(origin+path);
   for(const label of labels){
    const list=p.getByRole('region',{name:label,exact:true});
    await expect(list).toBeVisible({timeout:30000});
    await expect.poll(()=>list.evaluate(n=>n.scrollHeight>n.clientHeight)).toBe(true);
    const g=await list.evaluate(n=>{n.scrollTop=n.scrollHeight;return {height:n.clientHeight,scroll:getComputedStyle(n).overflowY,top:n.scrollTop,max:n.scrollHeight-n.clientHeight}});
    assert.equal(g.scroll,'auto');assert.ok(g.height<=Math.min(416,height*.48)+2,JSON.stringify(g));assert.ok(g.top>0&&Math.abs(g.top-g.max)<=2,JSON.stringify(g));
    if(label==='Historial de jornadas de caja')assert.ok(await list.evaluate(n=>[...n.querySelectorAll('[data-cash-history-row]')].filter(x=>{let a=x.getBoundingClientRect(),b=n.getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom}).length)<=5);
   }
  }
 });
 test(`product cards and edit form stay within the viewport at ${width}px`,{skip:!port},async t=>{
  const p=await createPage(t,width,height,'admin',longLists);await p.goto(origin+'/products');
  await expect(p.getByTestId('product-card')).toHaveCount(24);
  for(const n of [p.getByTestId('product-card').first(),p.locator('form').first()]){
   assert.ok(await n.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   const b=await n.boundingBox();assert.ok(b.x>=0&&b.x+b.width<=width+1,JSON.stringify(b));
  }
 });
 test(`POS cart focus preserves the navigation header at ${width}px`,{skip:!port||width>=640},async t=>{
  const p=await createPage(t,width,height,'admin');await p.goto(origin+'/pos');
  const menu=p.getByRole('button',{name:'Abrir menú de navegación'});await expect(menu).toBeVisible();
  const y=(await menu.boundingBox()).y;
  for(let i=0;i<3;i++){
   await p.getByRole('button',{name:/Ver carrito/}).click();
   await expect(menu).toBeVisible();assert.ok(Math.abs((await menu.boundingBox()).y-y)<=1);
   await menu.click();await expect(p.getByRole('dialog',{name:'Panel de navegación'})).toBeVisible();
   await p.keyboard.press('Escape');await expect(menu).toBeVisible();
   await p.locator('.operational-scroll').evaluate(n=>{n.scrollTop=0});
  }
 });
}

const catalogEditFixtures = {
  ...longLists,
  '/ingredients': [{
    ...stockFixtures[0], name: 'Insumo de prueba', unitId: 'unit', unit: { abbreviation: 'und' },
    isActive: true, costPrice: 200,
  }],
};
for (const [width, height] of [[320, 568], [375, 812], [390, 844], [430, 932], [1440, 900]]) {
  test(`product and ingredient edit action labels fit their buttons at ${width}px`, { skip: !port }, async t => {
    const p = await createPage(t, width, height, 'admin', catalogEditFixtures);
    for (const [path, card, saveLabel, createLabel] of [
      ['/products', 'product-card', 'Guardar cambios', 'Crear producto'],
      ['/ingredients', 'ingredient-card', 'Guardar cambios del insumo', 'Crear insumo'],
    ]) {
      await p.goto(origin + path);
      await p.getByTestId(card).first().click({ timeout: 30000 });
      const save = p.getByRole('button', { name: saveLabel, exact: true });
      const form = save.locator('xpath=ancestor::form');
      const remove = form.getByRole('button', { name: 'Eliminar', exact: true });
      const cancel = form.getByRole('button', { name: 'Cancelar', exact: true });
      await save.scrollIntoViewIfNeeded();
      for (const button of [save, remove, cancel]) {
        await expect(button).toBeVisible();
        const g = await button.evaluate(el => {
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const rects = [];
          while (text.nextNode()) {
            if (!text.currentNode.textContent.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(text.currentNode);
            rects.push(...Array.from(range.getClientRects(), r => r.toJSON()));
          }
          return {
            box: box.toJSON(), rects,
            left: box.left + parseFloat(style.paddingLeft),
            right: box.right - parseFloat(style.paddingRight),
          };
        });
        assert.ok(g.box.height >= 44 && g.box.left >= 0 && g.box.right <= width + 1, JSON.stringify(g));
        assert.ok(g.rects.length > 0 && g.rects.every(r => r.left >= g.left - 1 && r.right <= g.right + 1
          && r.top >= g.box.top && r.bottom <= g.box.bottom), JSON.stringify(g));
      }
      if (width < 640) {
        const main = await save.boundingBox();
        const secondary = await remove.boundingBox();
        const tertiary = await cancel.boundingBox();
        assert.ok(main.y + main.height <= secondary.y);
        assert.ok(Math.abs(secondary.y - tertiary.y) <= 1);
        assert.ok(Math.abs(main.width - (tertiary.x + tertiary.width - secondary.x)) <= 1);
      }
      await cancel.click();
      await expect(p.getByRole('button', { name: createLabel, exact: true })).toBeVisible();
    }
  });
}

const kitchenOpenedAt = '2026-12-08T19:00:00.000Z';
const deliveryCustomer = 'María Fernanda de la Peña Rodríguez';
const namedDelivery = {
  id: 'order-qa', number: 'CMD-QA', revision: 1, status: 'OPEN', type: 'DELIVERY',
  servedAt: null, openedAt: kitchenOpenedAt, updatedAt: kitchenOpenedAt,
  customerName: deliveryCustomer, table: null, notes: null,
  items: [{ id: 'line-qa', productId: 'p-qa', product: { name: 'Producto QA', code: 'QA' },
    quantity: 1, notes: null, modifiersSnapshot: [] }],
};
test('the single kitchen route with session puts the delivery customer between packing and creation', { skip: !port }, async t => {
  const p = await createPage(t, 390, 844, 'admin', {
    '/orders/kitchen/queue': { items: [namedDelivery], total: 1, page: 1, limit: 10000, snapshotComplete: true },
  });
  await p.goto(origin + '/cocina');
  const title = p.getByTestId('kitchen-ticket-title');
  await expect(title).toHaveText('Domicilio', { timeout: 30000 });
  const label = p.getByTestId('kitchen-ticket-customer');
  await expect(label).toHaveText('Cliente: ' + deliveryCustomer);
  const [packBox, labelBox, createdBox] = await Promise.all([
    p.getByText('Para empacar', { exact: true }).boundingBox(), label.boundingBox(),
    p.getByTestId('kitchen-ticket-header').locator('time').boundingBox(),
  ]);
  assert.ok(packBox.y < labelBox.y && createdBox.y > labelBox.y, 'customer belongs between packing and creation');
  const geom = await label.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const b = node.getBoundingClientRect();
    return [...range.getClientRects()].every(r => r.left >= b.left - 1 && r.right <= b.right + 1 && r.bottom <= b.bottom + 1);
  });
  assert.ok(geom, 'delivery name wraps without clipping');
  await expect(p.getByTestId('kitchen-ticket-content')).toContainText('Producto QA');
});

test('anonymous kitchen shows delivery type and never fetches named orders', { skip: !port }, async t => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  t.after(() => ctx.close());
  let privateReads = 0;
  await ctx.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/kitchen-display/snapshot') return route.fulfill({ json: {
      cashState: 'OPEN', sessionKey: 'a'.repeat(32), timing: { attention: 20, delayed: 25 },
      orders: [{ id: 'b'.repeat(32), type: 'DELIVERY', openedAt: kitchenOpenedAt,
        kitchenPendingSince: null, kitchenRoundId: 'd'.repeat(32), table: null,
        counterLabel: null, waiterLabel: null, notes: null,
        items: [{ id: 'c'.repeat(32), product: { name: 'Producto QA' }, quantity: 1, notes: null, modifiersSnapshot: [] }] }],
    } });
    if (path === '/api/orders/kitchen/queue') privateReads++;
    return route.fulfill({ status: 401, json: { message: 'Sin sesión' } });
  });
  const p = await ctx.newPage();
  await p.goto(origin + '/cocina');
  await expect(p.getByTestId('kitchen-ticket-title')).toHaveText('Domicilio', { timeout: 30000 });
  await expect(p.getByTestId('kitchen-ticket-customer')).toHaveCount(0);
  await p.goto(origin + '/cocina/operativa');
  await expect(p).toHaveURL(origin + '/cocina');
  await expect(p.getByTestId('kitchen-ticket-title')).toHaveText('Domicilio', { timeout: 30000 });
  await expect(p.getByText(deliveryCustomer, { exact: false })).toHaveCount(0);
  assert.equal(privateReads, 0);
});
