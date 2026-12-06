import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DeliveryExternalDataService } from './delivery-external-data.service';
import { DeliveryLocationService } from '../delivery-location.service';
import { DeliveryPricingEngine } from '../delivery-pricing/delivery-pricing.engine';
import { InMemoryExternalCache } from './in-memory-external-cache';

const profile = JSON.parse(readFileSync(resolve(__dirname, '../../../../../infra/environments/production/v2/delivery-google.profile.json'), 'utf8')) as Record<string, string>;
const keys = [...Object.keys(profile), 'GOOGLE_MAPS_API_KEY', 'DELIVERY_WEATHER_PROVIDER'];
const origin = { resolve: async () => ({ latitude: 3.25, longitude: -76.55, configured: true, source: 'settings' }) };

describe('FC02 commercial Google configuration readiness', () => {
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const originalFetch = global.fetch;
  beforeEach(() => {
    Object.assign(process.env, profile, { GOOGLE_MAPS_API_KEY: 'synthetic-fc02', DELIVERY_WEATHER_PROVIDER: 'none' });
    global.fetch = jest.fn().mockRejectedValue(new Error('unexpected external request'));
  });
  afterEach(() => {
    global.fetch = originalFetch;
    for (const key of keys) { if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key]; }
  });
  const service = () => new DeliveryExternalDataService(undefined, undefined, origin as never);
  it('reports configured Google geocoding and routes without dispatching', async () => {
    expect(await service().getConfiguration()).toMatchObject({ providers:{enabled:true,geocoding:'google',routing:'google',weather:null}, quoteReadiness:'READY_FOR_DESTINATION' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it.each([undefined, '', '   '])('does not present a missing credential as configured (%s)', async key => {
    if (key === undefined) delete process.env.GOOGLE_MAPS_API_KEY; else process.env.GOOGLE_MAPS_API_KEY = key;
    expect(await service().getConfiguration()).toMatchObject({ providers:{enabled:true,geocoding:null,routing:null}, quoteReadiness:'PROVIDER_API_KEY_MISSING' });
    expect((await new DeliveryLocationService().search({query:'Synthetic test address'})).warnings).toContain('PROVIDER_API_KEY_MISSING');
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('resolves search, verified place, geocoding and route into a checkout-ready quote with one admission per outbound request', async () => {
    const cache = new InMemoryExternalCache();
    const reserve = jest.fn().mockResolvedValue(undefined);
    const budget = { reserve };
    const place = { id:'fc02-verified-place', formattedAddress:'Carrera 10 # 1-20, Jamundí, Colombia', displayName:{text:'Synthetic address'}, location:{latitude:3.26,longitude:-76.54} };
    const geo = {status:'OK',results:[{formatted_address:place.formattedAddress,geometry:{location_type:'ROOFTOP',location:{lat:3.26,lng:-76.54}},address_components:[{long_name:'Jamundí',short_name:'Jamundí',types:['locality','political']},{long_name:'Valle del Cauca',short_name:'VAC',types:['administrative_area_level_1','political']},{long_name:'Colombia',short_name:'CO',types:['country','political']}]}]};
    const sent: string[] = [];
    global.fetch = jest.fn().mockImplementation(async (raw: string) => {
      const url = new URL(raw);
      sent.push(url.hostname + url.pathname);
      let response: unknown;
      if (url.hostname === 'places.googleapis.com' && url.pathname === '/v1/places:searchText') response = {places:[place]};
      else if (url.hostname === 'places.googleapis.com' && url.pathname === '/v1/places/fc02-verified-place') response = place;
      else if (url.hostname === 'maps.googleapis.com' && url.pathname === '/maps/api/geocode/json') response = geo;
      else if (url.hostname === 'routes.googleapis.com' && url.pathname === '/directions/v2:computeRoutes') response = {routes:[{distanceMeters:2000,duration:'300s'}]};
      else throw new Error('Unexpected external provider');
      return new Response(JSON.stringify(response), {status:200});
    });
    const location = new DeliveryLocationService(cache as never, undefined, origin as never, budget as never);
    const external = new DeliveryExternalDataService(cache as never, undefined, origin as never, budget as never);
    const found = await location.search({query:'Carrera 10 # 1-20'});
    expect(found.suggestions[0]?.placeId).toBe(place.id);
    const selected = await location.resolve({provider:'google',placeId:place.id});
    expect(selected).toMatchObject({placeId:place.id,latitude:3.26,longitude:-76.54,confidence:'HIGH'});
    const request = {addressText:place.formattedAddress,locationFormattedAddress:place.formattedAddress,locationProvider:'google',locationPlaceId:place.id,latitude:3.26,longitude:-76.54};
    const context = await external.resolveDeliveryContext(request);
    expect(context).toMatchObject({verifiedSelection:'GOOGLE_PLACE',route:{distanceKm:2,durationMinutes:5}});
    expect(context.weather.attempted).toBe(false);
    expect(context.warnings).not.toContain('EXTERNAL_PROVIDERS_DISABLED');
    expect(new DeliveryPricingEngine().quote({addressText:place.formattedAddress,context,weatherMode:'NONE',scheduleMode:'NORMAL'})).toMatchObject({pricingStatus:'AUTO_PRICED',canCheckout:true});
    await expect(external.resolveDeliveryContext({...request,latitude:40})).rejects.toMatchObject({response:{code:'DELIVERY_LOCATION_EXPIRED'}});
    const typed = await external.resolveDeliveryContext({addressText:place.formattedAddress});
    expect(typed.route.distanceKm).toBe(2);
    expect(reserve.mock.calls).toEqual([['PLACES_SEARCH'],['PLACES_DETAILS'],['ROUTING'],['GEOCODING']]);
    expect(sent).toHaveLength(4);
  });
  it('keeps the master gate closed and does not replace disabled Google with another routing provider', async () => {
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'false';
    expect(await service().getConfiguration()).toMatchObject({ providers:{enabled:false,geocoding:null,routing:null}, quoteReadiness:'EXTERNAL_PROVIDERS_DISABLED' });
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'true';
    process.env.DELIVERY_GOOGLE_ROUTES_ENABLED = 'false';
    expect(await service().getConfiguration()).toMatchObject({ providers:{routing:null},quoteReadiness:'ROUTING_PROVIDER_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
