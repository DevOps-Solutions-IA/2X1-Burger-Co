import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const { z } = requireWeb('zod');
const { zodResolver } = requireWeb('@hookform/resolvers/zod');
const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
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
