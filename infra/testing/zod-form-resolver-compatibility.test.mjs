import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const requireWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const { z } = requireWeb('zod');
const { zodResolver } = requireWeb('@hookform/resolvers/zod');
const ts = requireWeb('typescript');

function schemaFromPage(relativePath) {
  const source = readFileSync(new URL(`../../apps/web/src/app/${relativePath}`, import.meta.url), 'utf8');
  const file = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = file.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations]);
  const initializer = declarations.find(declaration => declaration.name.getText(file) === 'formSchema')?.initializer;
  assert.ok(initializer, `${relativePath} must expose its formSchema declaration`);
  assert.match(source, /resolver:\s*zodResolver\(formSchema\)/);
  // Evaluate only the trusted repository's schema expression, not the page or its effects.
  return runInNewContext(`(${initializer.getText(file)})`, { z }, { timeout: 1000 });
}

const schema = schemaFromPage('login/page.tsx');
const resolve = zodResolver(schema);
const options = { fields: {}, shouldUseNativeValidation: false };

test('patched Zod and resolver reject invalid login fields without throwing', async () => {
  const result = await resolve({ email: 'invalid', password: '' }, {}, options);
  assert.deepEqual(result.values, {});
  assert.equal(result.errors.email.type, 'invalid_format');
  assert.equal(result.errors.password.type, 'too_small');
});

test('patched Zod and resolver preserve valid login payload without coercion', async () => {
  const input = { email: 'controlled@example.test', password: 'synthetic-test-only' };
  const result = await resolve(input, {}, options);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.values, input);
});

test('login rejects seven-character passwords as the actual form requires', async () => {
  const result = await resolve({ email: 'controlled@example.test', password: '1234567' }, {}, options);
  assert.equal(result.errors.password?.type, 'too_small');
});

for (const page of ['waiter/login/page.tsx', 'delivery/login/page.tsx']) {
  test(`${page}: actual schema rejects short access fields and preserves valid payload`, async () => {
    const resolver = zodResolver(schemaFromPage(page));
    const invalid = await resolver({ name: 'A', accessCode: '123' }, {}, options);
    assert.deepEqual(invalid.values, {});
    assert.equal(invalid.errors.name.type, 'too_small');
    assert.equal(invalid.errors.accessCode.type, 'too_small');
    const payload = { name: 'AB', accessCode: '1234' };
    const valid = await resolver(payload, {}, options);
    assert.deepEqual(valid.errors, {});
    assert.equal(JSON.stringify(valid.values), JSON.stringify(payload));
  });
}
