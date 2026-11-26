import { OpenRouteServiceGeocodingProvider } from './openrouteservice-geocoding.provider';

describe('ORS address precision regression', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  function response(properties: Record<string, unknown>, coordinates: number[] = [-76.55, 3.25]) {
    return { ok: true, json: async () => ({ features: [{ geometry: { coordinates }, properties }] }) } as Response;
  }

  it('never accepts a confidence-one locality as a priced address and never retries city alone', async () => {
    const fetch = jest.fn().mockResolvedValue(response({ label: 'Jamundí, Colombia', layer: 'locality', confidence: 1, match_type: 'exact' }));
    global.fetch = fetch;
    const result = await new OpenRouteServiceGeocodingProvider(3000, 'synthetic-key').geocodeAddress({addressText:'Direccion inexistente QA 999999',city:'Jamundí'});
    expect(['EXACT', 'STRONG']).not.toContain(result.matchQuality);
    expect(result.latitude).toBeNull();
    for (const [url] of fetch.mock.calls) expect(new URL(url).searchParams.get('text')).toContain('Direccion inexistente QA 999999');
  });

  it.each(['street', 'neighbourhood', 'region', 'county', undefined])('does not promote %s precision to an exact house', async layer => {
    global.fetch = jest.fn().mockResolvedValue(response({ label: 'Carrera 22, Jamundí', layer, confidence: 1 }));
    const result = await new OpenRouteServiceGeocodingProvider(3000, 'synthetic-key').geocodeAddress({addressText:'Carrera 22 # 8-04'});
    expect(['EXACT','STRONG']).not.toContain(result.matchQuality);
  });

  it('requires the requested house number when the provider returns an address', async () => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',housenumber:'99-99',label:'Carrera 22 99-99',confidence:1}));
    const result = await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText:'Carrera 22 # 8-04'});
    expect(['EXACT','STRONG']).not.toContain(result.matchQuality);
  });

  it('accepts a precise matching house and rejects invalid coordinate ranges', async () => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Carrera 22',housenumber:'8-04',label:'Carrera 22 8-04, Jamundí',confidence:0.95}));
    const provider = new OpenRouteServiceGeocodingProvider(3000,'synthetic-key');
    expect(await provider.geocodeAddress({addressText:'Carrera 22 # 8-04'})).toMatchObject({matchQuality:'EXACT',latitude:3.25,longitude:-76.55});
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',housenumber:'8-04',confidence:1},[999,123]));
    expect((await provider.geocodeAddress({addressText:'Carrera 22 # 8-04'})).latitude).toBeNull();
  });
  it('rejects a different street even when the house number and provider confidence match', async () => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Carrera 99',housenumber:'8-04',label:'Carrera 99 8-04, Jamundí',confidence:0.99}));
    expect((await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText:'Carrera 22 # 8-04'})).latitude).toBeNull();
  });
  it('accepts the same street abbreviated and a city after the house without a comma', async () => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Carrera 22',housenumber:'8-04',label:'Carrera 22 8-04, Jamundí',confidence:0.99}));
    expect((await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText:'Cra 22 # 8-04 Jamundí'})).matchQuality).toBe('EXACT');
  });
  it('does not let a house-number token satisfy a different street number', async () => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Carrera 99',housenumber:'8-04',label:'Carrera 99 8-04, Jamundí',confidence:0.99}));
    expect((await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText:'Carrera 8 # 8-04'})).latitude).toBeNull();
  });
  it.each(['80-4', '804', '8-40'])('does not collapse house-number components into %s', async housenumber => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Carrera 22',housenumber,label:`Carrera 22 ${housenumber}, Jamundí`,confidence:0.99}));
    expect((await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText:'Carrera 22 # 8-04'})).latitude).toBeNull();
  });
  it.each(['Calle 11 # 2A-167', 'Calle 11 2A-167', 'Cl 11 2A 167', 'Calle 11 # 2A 167', 'Calle 11 2A-167 Jamundí'])('recognizes equivalent explicit Colombian number components: %s', async addressText => {
    const fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Calle 11',housenumber:'2A-167',label:'Calle 11 2A-167, Jamundí',confidence:0.99}));
    global.fetch = fetch;
    const result = await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText});
    expect(result).toMatchObject({matchQuality:'EXACT',latitude:3.25,longitude:-76.55});
    expect(new URL(fetch.mock.calls[0]![0]).searchParams.get('text')).toMatch(/# 2A-167/i);
  });
  it.each(['Calle 11', 'Calle 11 2A167', 'Calle 11 2A-176', 'Calle 12 2A-167', 'Jamundí', 'Calle 11 # 2A-167 99'])('does not guess a building or accept a different address: %s', async addressText => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Calle 11',housenumber:'2A-167',label:'Calle 11 2A-167, Jamundí',confidence:0.99}));
    expect((await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText})).latitude).toBeNull();
  });
  it('preserves the literal suffix in an address such as 2AS 167', async () => {
    global.fetch = jest.fn().mockResolvedValue(response({layer:'address',street:'Calle 11',housenumber:'2AS-167',label:'Calle 11 2AS-167, Jamundí',confidence:0.99}));
    expect((await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText:'calle 11 2as 167'})).matchQuality).toBe('EXACT');
    expect((await new OpenRouteServiceGeocodingProvider(3000,'synthetic-key').geocodeAddress({addressText:'calle 11 2a 167'})).latitude).toBeNull();
  });

});
