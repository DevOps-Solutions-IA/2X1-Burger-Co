import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../src/features/pos/delivery-availability.ts', import.meta.url);
let helper;
let searchIssue;
function availability(input) {
  assert.ok(existsSync(file), 'delivery availability presentation helper must exist');
  if (!helper) {
    const exports = {};
    Function('exports', ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText)(exports);
    helper = exports.getDeliveryAvailability;
    searchIssue = exports.getDeliverySearchIssue;
  }
  return helper(input);
}

const blocked = (reasonCode, warnings = []) => ({
  pricingStatus: 'PROVIDER_UNAVAILABLE', canCheckout: false, reasonCode, warnings,
});

test('missing origin explains configuration instead of promising that retry will fix it', () => {
  const result = availability(blocked('ORIGIN_COORDINATES_MISSING', ['EXTERNAL_PROVIDERS_DISABLED']));
  assert.equal(result.kind, 'SETUP_REQUIRED');
  assert.equal(result.reasonCode, 'ORIGIN_COORDINATES_MISSING');
  assert.equal(result.label, 'Configuración pendiente');
  assert.equal(result.humanMessage, 'Falta configurar la ubicación del local para calcular el domicilio.');
  assert.equal(result.actionLabel, 'Solicita configurar el origen del local.');
  assert.equal(result.action, 'CONFIGURE');
  assert.equal(result.quoteAvailable, false);
  assert.equal(result.retryable, false);
});

for (const [code, message] of [
  ['EXTERNAL_PROVIDERS_DISABLED', 'Los proveedores de domicilio están deshabilitados en este entorno.'],
  ['PROVIDER_API_KEY_MISSING', 'Falta configurar la credencial del proveedor de domicilio.'],
]) {
  test(`${code} is setup, not a transient outage`, () => {
    const result = availability(blocked('GEOCODING_UNAVAILABLE', [code]));
    assert.equal(result.kind, 'SETUP_REQUIRED');
    assert.equal(result.reasonCode, code);
    assert.equal(result.humanMessage, message);
    assert.equal(result.retryable, false);
    assert.equal(result.quoteAvailable, false);
  });
}

test('nested provider warnings retain explicit setup evidence', () => {
  const result = availability({ ...blocked('GEOCODING_UNAVAILABLE'),
    providerUsage: { warnings: ['PROVIDER_API_KEY_MISSING'] } });
  assert.equal(result.kind, 'SETUP_REQUIRED');
  assert.equal(result.reasonCode, 'PROVIDER_API_KEY_MISSING');
  assert.equal(availability({ ...blocked('ROUTING_UNAVAILABLE'),
    providersUsed: { warnings: ['EXTERNAL_PROVIDERS_DISABLED'] } }).kind, 'SETUP_REQUIRED');
});

for (const code of ['GEOCODING_UNAVAILABLE', 'ROUTING_UNAVAILABLE', 'PROVIDER_UNAVAILABLE',
  'PROVIDER_CIRCUIT_OPEN', 'PROVIDER_QUOTA_HARD_LIMIT', 'PROVIDER_USAGE_UNAVAILABLE', 'ERROR_RETRYABLE']) {
  test(`${code} is unavailable without inventing a fee or readiness`, () => {
    const result = availability(blocked(code));
    assert.equal(result.kind, 'PROVIDER_UNAVAILABLE');
    assert.equal(result.reasonCode, code);
    assert.equal(result.quoteAvailable, false);
    assert.equal(result.retryable, code !== 'PROVIDER_QUOTA_HARD_LIMIT');
    assert.ok(result.humanMessage);
    assert.ok(result.actionLabel);
    assert.equal('finalFee' in result, false);
    assert.equal('suggestedFee' in result, false);
    assert.equal('canCheckout' in result, false, 'presentation does not issue checkout authority');
  });
}

for (const code of ['DESTINATION_MISSING', 'DESTINATION_COORDINATES_MISSING',
  'DESTINATION_COORDINATES_LOW_CONFIDENCE', 'GEOCODING_NOT_FOUND', 'GEOCODING_AMBIGUOUS',
  'LOCAL_ZONE_AMBIGUOUS', 'LOW_CONFIDENCE_ROUTE', 'NEEDS_ADDRESS_CORRECTION', 'INVALID_INPUT']) {
  test(`${code} asks for an address correction, not provider activation`, () => {
    const result = availability({ pricingStatus: 'NEEDS_ADDRESS_CORRECTION', reasonCode: code, canCheckout: false });
    assert.equal(result.kind, 'ADDRESS_REQUIRED');
    assert.equal(result.reasonCode, code);
    assert.equal(result.action, 'CORRECT_ADDRESS');
    assert.equal(result.quoteAvailable, false);
    assert.equal(result.retryable, false);
  });
}

test('coverage remains a distinct block even if provider warnings are also present', () => {
  const result = availability({ pricingStatus: 'OUT_OF_COVERAGE', reasonCode: 'OUT_OF_COVERAGE',
    canCheckout: false, warnings: ['EXTERNAL_PROVIDERS_DISABLED'] });
  assert.equal(result.kind, 'OUT_OF_COVERAGE');
  assert.equal(result.action, 'REVIEW');
  assert.equal(result.retryable, false);
});

for (const status of ['LOCAL_FREE', 'AUTO_PRICED']) {
  test(`${status} preserves a backend-approved quote despite non-blocking warnings`, () => {
    const result = availability({ pricingStatus: status, canCheckout: true,
      finalFee: status === 'LOCAL_FREE' ? 0 : 5000, requiresManualQuote: false,
      warnings: ['ORIGIN_COORDINATES_MISSING', 'WEATHER_UNAVAILABLE', 'CACHE_UNAVAILABLE', 'PROVIDER_QUOTA_SOFT_LIMIT'] });
    assert.equal(result.kind, 'READY');
    assert.equal(result.quoteAvailable, true);
    assert.equal(result.action, null);
    assert.equal(result.actionLabel, null);
    assert.equal(result.retryable, false);
  });

  test(`${status} does not grant readiness without exact backend canCheckout=true`, () => {
    for (const value of [false, undefined, null, 'true', 1]) {
      assert.equal(availability({ pricingStatus: status, canCheckout: value,
        finalFee: status === 'LOCAL_FREE' ? 0 : 5000, requiresManualQuote: false }).quoteAvailable, false);
    }
  });

  test(`${status} refuses missing, null, non-numeric, negative or non-finite final fees`, () => {
    for (const finalFee of [undefined, null, NaN, Infinity, -Infinity, -1, '0', '5000', false, {}]) {
      const result = availability({ pricingStatus: status, canCheckout: true, finalFee,
        suggestedFee: 5000, requiresManualQuote: false });
      assert.equal(result.quoteAvailable, false, `must reject finalFee=${String(finalFee)}`);
      assert.notEqual(result.kind, 'READY');
    }
    assert.equal(availability({ pricingStatus: status, canCheckout: true,
      suggestedFee: 5000, requiresManualQuote: false }).quoteAvailable, false);
  });

  test(`${status} rejects a manual quote requirement even with an approved-looking final fee`, () => {
    for (const requiresManualQuote of [true, 'true', null, 1]) {
      assert.equal(availability({ pricingStatus: status, canCheckout: true,
        finalFee: status === 'LOCAL_FREE' ? 0 : 5000, requiresManualQuote }).quoteAvailable, false);
    }
  });
}

test('LOCAL_FREE requires exactly zero, not a positive final fee', () => {
  const result = availability({ pricingStatus: 'LOCAL_FREE', canCheckout: true,
    finalFee: 5000, requiresManualQuote: false });
  assert.equal(result.quoteAvailable, false);
  assert.notEqual(result.kind, 'READY');
});

test('AUTO_PRICED accepts the explicit zero final fee permitted by the server contract', () => {
  assert.equal(availability({ pricingStatus: 'AUTO_PRICED', canCheckout: true,
    finalFee: 0, requiresManualQuote: false }).quoteAvailable, true);
});

test('an explicit final fee is never replaced by a different suggestion', () => {
  const input = Object.freeze({ pricingStatus: 'AUTO_PRICED', canCheckout: true,
    finalFee: 5000, suggestedFee: 8000, requiresManualQuote: false });
  assert.equal(availability(input).quoteAvailable, true);
  assert.equal(input.finalFee, 5000);
  assert.equal(input.suggestedFee, 8000);
  assert.equal('finalFee' in availability(input), false);
});

test('legacy typed snapshots with an explicit valid final fee remain presentable', () => {
  for (const [pricingStatus, finalFee] of [['LOCAL_FREE', 0], ['AUTO_PRICED', 5000]]) {
    assert.equal(availability({ pricingStatus, canCheckout: true, finalFee }).quoteAvailable, true);
  }
});

test('pending and legacy/manual/unknown states are never represented as automatic quotes', () => {
  for (const input of [undefined, null, {}]) {
    const result = availability(input);
    assert.equal(result.kind, 'PENDING');
    assert.equal(result.quoteAvailable, false);
  }
  for (const status of ['MANUAL_CONFIRMED', 'MANUAL_QUOTE_REQUIRED', 'FUTURE_STATUS']) {
    const result = availability({ pricingStatus: status, canCheckout: true, finalFee: 0 });
    assert.equal(result.kind, 'REVIEW_REQUIRED');
    assert.equal(result.quoteAvailable, false);
  }
  assert.equal(availability({ pricingStatus: 'PROVIDER_UNAVAILABLE', canCheckout: true }).quoteAvailable, false);
});

test('raw provider text, addresses, credentials and unknown reason codes are never echoed', () => {
  const privateText = 'opaque-private-test-value';
  for (const input of [
    { pricingStatus: privateText, reasonCode: privateText, humanMessage: privateText, warnings: [privateText] },
    { ...blocked('GEOCODING_UNAVAILABLE'), humanMessage: privateText },
    { ...blocked('GEOCODING_UNAVAILABLE'), warnings: [`PROVIDER_API_KEY_MISSING:${privateText}`] },
    { pricingStatus: { privateText }, reasonCode: ['ORIGIN_COORDINATES_MISSING'], warnings: { privateText } },
  ]) {
    assert.equal(JSON.stringify(availability(input)).includes(privateText), false);
  }
});

test('presentation is deterministic and does not mutate the quote or its snapshot', () => {
  const input = Object.freeze({ ...blocked('GEOCODING_UNAVAILABLE', Object.freeze(['PROVIDER_API_KEY_MISSING'])),
    finalFee: 5000, suggestedFee: 5000, calculationVersion: 'snapshot-version' });
  assert.deepEqual(availability(input), availability(input));
  assert.equal(input.finalFee, 5000);
  assert.equal(input.calculationVersion, 'snapshot-version');
});

test('provider outage takes precedence over missing coordinates caused by the outage', () => {
  for (const code of ['GEOCODING_UNAVAILABLE', 'PROVIDER_TIMEOUT', 'PROVIDER_RATE_LIMITED', 'PROVIDER_CIRCUIT_OPEN', 'PROVIDER_QUOTA_HARD_LIMIT', 'PROVIDER_USAGE_UNAVAILABLE']) {
    const result = availability(blocked(code, ['DESTINATION_MISSING', 'DESTINATION_COORDINATES_MISSING']));
    assert.equal(result.kind, 'PROVIDER_UNAVAILABLE');
    assert.equal(result.reasonCode, code);
    assert.equal(result.quoteAvailable, false);
  }
  const denied = availability(blocked('GEOCODING_UNAVAILABLE', ['PROVIDER_ACCESS_DENIED', 'DESTINATION_MISSING']));
  assert.equal(denied.kind, 'SETUP_REQUIRED');
  assert.equal(denied.reasonCode, 'PROVIDER_ACCESS_DENIED');
});

test('suggestions expose safe, distinct provider reasons instead of generic advice', () => {
  availability(null);
  assert.match(searchIssue(['PROVIDER_ACCESS_DENIED']), /rechazó el acceso/);
  assert.match(searchIssue(['PROVIDER_RATE_LIMITED']), /limitó temporalmente/);
  assert.match(searchIssue(['PROVIDER_TIMEOUT']), /tardó demasiado/);
  assert.match(searchIssue(['PROVIDER_USAGE_UNAVAILABLE']), /verificar la disponibilidad/);
  assert.equal(searchIssue(['GEOCODING_NOT_FOUND']), null);
  assert.equal(searchIssue(['unknown raw secret text']), null);
  assert.match(searchIssue([], true), /no está disponible/);
});

test('explicit ambiguous local address is not masked by incidental missing-origin warnings', () => {
  const result = availability({
    pricingStatus: 'NEEDS_ADDRESS_CORRECTION',
    reasonCode: 'LOCAL_ZONE_AMBIGUOUS',
    canCheckout: false,
    finalFee: null,
    warnings: ['ORIGIN_COORDINATES_MISSING', 'LOCAL_ZONE_AMBIGUOUS'],
  });
  assert.equal(result.kind, 'ADDRESS_REQUIRED');
  assert.equal(result.reasonCode, 'LOCAL_ZONE_AMBIGUOUS');
  assert.equal(result.action, 'CORRECT_ADDRESS');
  assert.equal(result.quoteAvailable, false);
  assert.equal(result.retryable, false);
});
