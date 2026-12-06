import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkDeliveryGoogleProfile } from './check-delivery-google-profile.mjs';
const profile = JSON.parse(readFileSync(new URL('../environments/production/v2/delivery-google.profile.json', import.meta.url)));
const enabled = { ...profile, GOOGLE_MAPS_API_KEY: 'synthetic-fixture-only', DELIVERY_WEATHER_PROVIDER: 'none' };
test('FC02 accepts the exact explicit configuration without exposing credentials', () => {
  assert.deepEqual(checkDeliveryGoogleProfile(enabled), {status:'PASS_CONFIGURATION_ONLY', blockers:[]});
  assert.deepEqual(checkDeliveryGoogleProfile({...enabled, DELIVERY_WEATHER_PROVIDER:'openmeteo'}).blockers, []);
});
for (const key of Object.keys(profile)) {
  test(`FC02 rejects missing or altered ${key}`, () => {
    const missing = {...enabled}; delete missing[key];
    assert.ok(checkDeliveryGoogleProfile(missing).blockers.includes(key));
    assert.ok(checkDeliveryGoogleProfile({...enabled,[key]:'invalid'}).blockers.includes(key));
  });
}
test('FC02 blocks blank and whitespace credentials, unknown weather and never includes a secret in output', () => {
  for(const key of [undefined,'','  ',' synthetic-fixture-only ']) {
    const result=checkDeliveryGoogleProfile({...enabled,GOOGLE_MAPS_API_KEY:key,DELIVERY_WEATHER_PROVIDER:undefined});
    assert.deepEqual(result.blockers,['GOOGLE_MAPS_API_KEY','DELIVERY_WEATHER_PROVIDER']);
    assert.ok(!JSON.stringify(result).includes('synthetic-fixture-only'));
  }
});
