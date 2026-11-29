import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

test('beverage sync sends opening stock only for creates, including when pruning', { timeout: 10000 }, async () => {
  const products = [
    { id: 'known', code: 'CC-ORG-1500', currentStock: '2.125', category: { name: 'Bebidas' } },
    { id: 'obsolete', code: 'OLD', currentStock: '7', category: { name: 'Aguas' } },
  ];
  const replies = {
    'POST /auth/login': { accessToken: 'test-token' },
    'GET /products': products,
    'GET /categories': [{ id: 'drinks', name: 'Bebidas' }, { id: 'water', name: 'Aguas' }],
    'GET /units': [{ id: 'unit', code: 'unit' }],
  };
  const writes = [];
  const server = createServer(async (request, response) => {
    const route = `${request.method} ${request.url}`;
    let body = '';
    for await (const chunk of request) body += chunk;
    response.setHeader('Content-Type', 'application/json');
    if (replies[route]) {
      response.end(JSON.stringify(replies[route]));
      return;
    }
    if (route === 'POST /products' || route === 'PATCH /products/known' || route === 'PATCH /products/obsolete') {
      const payload = JSON.parse(body);
      writes.push({ route, payload, auditSource: request.headers['x-audit-source'] });
      if (request.method === 'PATCH' && Object.hasOwn(payload, 'currentStock')) response.statusCode = 400;
      response.end('{}');
      return;
    }
    response.statusCode = 404;
    response.end('{}');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('./sync-beverage-catalog.mjs', import.meta.url)),
    ], {
      timeout: 8000,
      env: {
        API_URL: `http://127.0.0.1:${server.address().port}`,
        ADMIN_PASSWORD: 'test-password',
        CATALOG_SYNC_ALLOW_WRITE: 'true',
        BEVERAGE_SYNC_PRUNE: 'true',
      },
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const updated = writes.find(({ route }) => route === 'PATCH /products/known');
  assert.equal(updated.payload.code, 'CC-ORG-1500');
  assert.equal(updated.payload.salePrice, 9000);
  assert.equal(Object.hasOwn(updated.payload, 'currentStock'), false);
  const created = writes.filter(({ route }) => route === 'POST /products');
  assert.ok(created.length > 0);
  assert.ok(created.every(({ payload }) => payload.currentStock > 0));
  assert.equal(created.find(({ payload }) => payload.code === 'CC-ORG-400').payload.currentStock, 18);
  assert.deepEqual(writes.find(({ route }) => route === 'PATCH /products/obsolete').payload, { isActive: false });
  assert.ok(writes.every(({ auditSource }) => auditSource === 'catalog_sync'));
});
