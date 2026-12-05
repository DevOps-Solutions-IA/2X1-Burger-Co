import { DeliveryExternalDataService } from '../providers/delivery-external-data.service';
import { DeliveryPricingService } from './delivery-pricing.service';
import type { DeliveryPricingRequest, DeliveryScheduleMode } from './delivery-pricing.types';

const request: DeliveryPricingRequest = {
  addressText: 'Verified destination fixture', orderSubtotal: 20_000,
  location: { latitude: 4.65, longitude: -74.1, provider: 'fixture-location', confidence: 'HIGH' },
};

function harness() {
  const external = DeliveryExternalDataService.createForTesting({
    providersEnabled: true, origin: { latitude: 4.66, longitude: -74.1 },
    routingProvider: { providerName: 'fixture-route', getRoute: async () => ({
      provider: 'fixture-route', distanceKm: 1.5, durationMinutes: 15,
      routeConfidence: 'HIGH', warnings: [],
    }) },
    weatherProvider: { providerName: 'fixture-weather', getCurrentWeather: async () => ({
      provider: 'fixture-weather', isRaining: false, rainIntensity: 'NONE', precipitationMm: 0,
      confidence: 'HIGH', fetchedAt: new Date(), warnings: [],
    }) },
  });
  const resolveContext = jest.spyOn(external, 'resolveDeliveryContext');
  const createAudit = jest.fn().mockResolvedValue({ id: 'audit' });
  const service = new DeliveryPricingService(external, { setting: { findUnique: jest.fn().mockResolvedValue(null) }, deliveryPricingAudit: { create: createAudit } } as never);
  return { service, external, resolveContext, createAudit };
}

describe('operational delivery estimate uses the server clock in America/Bogota (no DB/network)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it.each<[string, DeliveryScheduleMode, number]>([
    ['2026-11-05T00:00:00-05:00', 'NIGHT', 1500],
    ['2026-11-05T05:59:59.999-05:00', 'NIGHT', 1500],
    ['2026-11-05T06:00:00-05:00', 'NORMAL', 0],
    ['2026-11-05T11:59:59.999-05:00', 'NORMAL', 0],
    ['2026-11-05T12:00:00-05:00', 'PEAK', 1000],
    ['2026-11-05T14:59:59.999-05:00', 'PEAK', 1000],
    ['2026-11-05T15:00:00-05:00', 'NORMAL', 0],
    ['2026-11-05T17:59:59.999-05:00', 'NORMAL', 0],
    ['2026-11-05T18:00:00-05:00', 'PEAK', 1000],
    ['2026-11-05T20:59:59.999-05:00', 'PEAK', 1000],
    ['2026-11-05T21:00:00-05:00', 'NIGHT', 1500],
    ['2026-11-05T23:59:59.999-05:00', 'NIGHT', 1500],
    ['2026-11-07T12:00:00-05:00', 'PEAK', 1000],
    ['2026-11-07T14:59:59.999-05:00', 'PEAK', 1000],
    ['2026-11-07T15:00:00-05:00', 'NORMAL', 0],
    ['2026-11-07T17:59:59.999-05:00', 'NORMAL', 0],
    ['2026-11-07T18:00:00-05:00', 'WEEKEND_PEAK', 1000],
    ['2026-11-07T20:59:59.999-05:00', 'WEEKEND_PEAK', 1000],
    ['2026-11-07T21:00:00-05:00', 'NIGHT', 1500],
    ['2026-11-08T18:00:00-05:00', 'WEEKEND_PEAK', 1000],
    ['2026-11-08T21:00:00-05:00', 'NIGHT', 1500],
    // Saturday/Monday in UTC are still Friday/Sunday evenings in Bogota.
    ['2026-11-07T00:30:00Z', 'PEAK', 1000],
    ['2026-11-09T00:30:00Z', 'WEEKEND_PEAK', 1000],
  ])('at server instant %s applies %s with surcharge %s', async (instant, mode, surcharge) => {
    jest.setSystemTime(new Date(instant));
    const { service } = harness();
    const result = await service.estimate(request);
    expect(result.pricingStatus).toBe('AUTO_PRICED');
    expect(result.schedule).toEqual({ mode, surcharge });
    expect(result.finalFee).toBe(5000 + surcharge);
  });

  it.each([
    { scheduleMode: 'NORMAL', requestedAt: '2000-01-01T09:00:00-05:00' },
    { scheduleMode: 'NIGHT', requestedAt: '2099-01-01T23:00:00-05:00' },
    { scheduleMode: 'WEEKEND_PEAK', requestedAt: 'invalid-date' },
  ])('ignores client schedule/time overrides and audits only the operational inputs: %j', async overrides => {
    const now = new Date('2026-11-05T12:01:00-05:00');
    jest.setSystemTime(now);
    const input = Object.freeze({ ...request, ...overrides });
    const { service, resolveContext, createAudit } = harness();
    const result = await service.estimate(input);
    expect(result.schedule).toEqual({ mode: 'PEAK', surcharge: 1000 });
    expect(resolveContext).toHaveBeenCalledWith(expect.objectContaining({ requestedAt: now }));
    expect(createAudit).toHaveBeenCalledWith({ data: expect.objectContaining({
      requestJson: expect.objectContaining({ requestedAt: now.toISOString(), scheduleMode: 'PEAK' }),
    }) });
    expect(input).toMatchObject(overrides);
  });

  it('passes an explicit mode without using host-local Date.getHours/getDay, even without providers', async () => {
    jest.setSystemTime(new Date('2026-11-09T00:30:00Z'));
    jest.spyOn(Date.prototype, 'getHours').mockImplementation(() => { throw new Error('Host-local hour is forbidden'); });
    jest.spyOn(Date.prototype, 'getDay').mockImplementation(() => { throw new Error('Host-local day is forbidden'); });
    const result = await new DeliveryPricingService().estimate({
      ...request, requestedAt: '2026-11-05T09:00:00-05:00',
    });
    expect(result.schedule.mode).toBe('WEEKEND_PEAK');
    expect(result.canCheckout).toBe(false);
  });

  it('leaves quote as a pure utility that still honors its explicit caller schedule', async () => {
    jest.setSystemTime(new Date('2026-11-05T12:01:00-05:00'));
    const { service, external } = harness();
    const context = await external.resolveDeliveryContext({
      latitude: 4.65, longitude: -74.1, locationProvider: 'fixture-location', locationConfidence: 'HIGH',
    });
    expect(service.quote({ ...request, context, scheduleMode: 'NIGHT' }).schedule)
      .toEqual({ mode: 'NIGHT', surcharge: 1500 });
  });
});
