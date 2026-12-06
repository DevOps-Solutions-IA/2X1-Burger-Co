import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const profile = Object.freeze(JSON.parse(readFileSync(new URL('../environments/production/v2/delivery-google.profile.json', import.meta.url), 'utf8')));

// Offline configuration check only. Never prints credentials or enables a provider.
export function checkDeliveryGoogleProfile(env) {
  const blockers = Object.entries(profile).filter(([key, value]) => env[key] !== value).map(([key]) => key);
  const credential = env.GOOGLE_MAPS_API_KEY;
  if (typeof credential !== 'string' || !credential.trim() || /\s/.test(credential)) blockers.push('GOOGLE_MAPS_API_KEY');
  // Weather affects commercial pricing. Require the existing approved choice explicitly.
  if (!['none', 'openmeteo'].includes(env.DELIVERY_WEATHER_PROVIDER)) blockers.push('DELIVERY_WEATHER_PROVIDER');
  return { status: blockers.length ? 'BLOCKED_CONFIGURATION' : 'PASS_CONFIGURATION_ONLY', blockers };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkDeliveryGoogleProfile(process.env);
  console.log(JSON.stringify(result));
  process.exitCode = result.blockers.length ? 1 : 0;
}
