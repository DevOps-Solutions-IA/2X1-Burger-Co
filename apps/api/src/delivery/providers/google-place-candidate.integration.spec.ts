import { PrismaService } from '../../prisma/prisma.service';
import { useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { PrismaExternalCache } from './prisma-external-cache';
import { DeliveryLocationService } from '../delivery-location.service';
import { DeliveryExternalDataService } from './delivery-external-data.service';
import { googlePlaceLookup } from './google-place-candidate';

describe('G05 Google selection real PostgreSQL precision', () => {
  let prisma: PrismaService;
  const originalFetch = global.fetch;
  const flags = { DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'true', DELIVERY_PLACES_PROVIDER: 'google', DELIVERY_GOOGLE_GEOCODING_ENABLED: 'true', DELIVERY_GOOGLE_PLACES_ENABLED: 'true', DELIVERY_GEOCODING_PROVIDER: 'google', DELIVERY_ROUTING_PROVIDER: 'google', DELIVERY_GOOGLE_ROUTES_ENABLED: 'true', DELIVERY_WEATHER_PROVIDER: 'none', GOOGLE_MAPS_API_KEY: 'synthetic-g05-test' };
  const previous = Object.fromEntries(Object.keys(flags).map(k => [k, process.env[k]]));
  const point = { latitude: 3.1234567890123457, longitude: -76.12345678901235 };
  const address = 'Synthetic precision address, Jamundí';
  const id = 'G05CaseSensitiveA';
  beforeAll(async () => { const db = useGlobalAdjustmentTestDatabase(); prisma = new PrismaService(); const [r] = await prisma.$queryRaw<Array<{name:string}>>`select current_database() as name`; expect(r?.name).toBe(db); });
  beforeEach(async () => { Object.assign(process.env, flags); await prisma.externalApiCache.deleteMany({where:{provider:'google',cacheType:'PLACE_DETAILS',cacheKey:{in:[googlePlaceLookup(id).cacheKey,googlePlaceLookup(id.toLowerCase()).cacheKey,'details-v1:g05casesensitivea']}}}); });
  afterEach(() => { global.fetch = originalFetch; for (const [k,v] of Object.entries(previous)) { if(v===undefined) delete process.env[k]; else process.env[k]=v; } });
  afterAll(async () => { await prisma?.$disconnect(); });
  const origin = { resolve: async () => ({configured:true,latitude:3.25,longitude:-76.55,source:'settings'}) } as never;
  const budget = {reserve:jest.fn().mockResolvedValue(undefined)} as never;
  it('reproduces JSON precision loss, then returns a stable candidate and rejects altered coordinates', async () => {
    const cache = new PrismaExternalCache(prisma);
    const original = {provider:'google',placeId:id,formattedAddress:address,...point,confidence:'HIGH'};
    await cache.set({provider:'google',cacheType:'PLACE_DETAILS',cacheKey:'details-v1:g05casesensitivea'},original,60);
    const legacy = await cache.get<typeof original>({provider:'google',cacheType:'PLACE_DETAILS',cacheKey:'details-v1:g05casesensitivea'});
    expect(legacy?.latitude).not.toBe(point.latitude);
    await cache.delete({provider:'google',cacheType:'PLACE_DETAILS',cacheKey:'details-v1:g05casesensitivea'});
    global.fetch = jest.fn().mockImplementation(async (url: string) => new Response(JSON.stringify(url.includes('computeRoutes') ? {routes:[{distanceMeters:2000,duration:'300s'}]} : {id,formattedAddress:address,location:point}),{status:200}));
    const selected = await new DeliveryLocationService(cache,undefined,origin,budget).resolve({provider:'google',placeId:id});
    expect(selected).toMatchObject({placeId:id,latitude:3.1234568,longitude:-76.1234568});
    const persisted = await cache.get<typeof original>(googlePlaceLookup(id));
    expect(persisted?.latitude).toBe(selected.latitude); expect(persisted?.longitude).toBe(selected.longitude);
    const request = {addressText:address,locationFormattedAddress:address,locationProvider:'google',locationPlaceId:id,latitude:selected.latitude!,longitude:selected.longitude!};
    const external = new DeliveryExternalDataService(cache,undefined,origin,budget);
    expect((await external.resolveDeliveryContext(request)).verifiedSelection).toBe('GOOGLE_PLACE');
    await expect(external.resolveDeliveryContext({...request,latitude:request.latitude+0.0000001})).rejects.toMatchObject({response:{code:'DELIVERY_LOCATION_EXPIRED'}});
    await expect(external.resolveDeliveryContext({...request,locationPlaceId:id.toLowerCase()})).rejects.toMatchObject({response:{code:'DELIVERY_LOCATION_EXPIRED'}});
    expect(googlePlaceLookup(id).cacheKey).not.toBe(googlePlaceLookup(id.toLowerCase()).cacheKey);
  });
  it('fails closed if the durable cache cannot return the candidate', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({id,formattedAddress:address,location:point}),{status:200}));
    const cache = {get:jest.fn().mockResolvedValue(null),set:jest.fn().mockResolvedValue(undefined)} as never;
    expect(await new DeliveryLocationService(cache,undefined,origin,budget).resolve({provider:'google',placeId:id})).toMatchObject({placeId:null,latitude:null,warnings:['CACHE_UNAVAILABLE']});
  });
});
