import { OrdersService } from './orders.service';
import { DeliveryPricingService } from '../../delivery/delivery-pricing/delivery-pricing.service';
import { DeliveryExternalDataService } from '../../delivery/providers/delivery-external-data.service';

describe('delivery quote and persisted order subtotal parity', () => {
  afterEach(() => jest.useRealTimers());

  it.each([[35000, 8000], [80000, 7000], [120000, 6000]])('uses the actual product subtotal %s for the saved fee %s', async (orderSubtotal, fee) => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-09T15:00:00Z'));
    const external = DeliveryExternalDataService.createForTesting({
      origin: { latitude: 3.2546323, longitude: -76.5565635 }, providersEnabled: true,
      routingProvider: { providerName: 'test-route', getRoute: async () => ({
        provider: 'test-route', distanceKm: 3.35, durationMinutes: 8, routeConfidence: 'HIGH', warnings: [],
      }) },
      weatherProvider: { providerName: 'test-weather', getCurrentWeather: async () => ({
        provider: 'test-weather', isRaining: false, precipitationMm: 0, rainIntensity: 'NONE',
        confidence: 'HIGH', fetchedAt: new Date(), warnings: [],
      }) },
    });
    const pricing = new DeliveryPricingService(external);
    const input = { orderSubtotal, addressText: 'Destino confirmado', latitude: 3.258, longitude: -76.542,
      location: { provider: 'coordinates', latitude: 3.258, longitude: -76.542, confidence: 'MEDIUM' as const } };
    const quote = await pricing.estimate(input);
    expect(quote.finalFee).toBe(fee);
    const service = new OrdersService({} as never, {} as never, {} as never, {} as never,
      pricing, {} as never, {} as never, {} as never);
    const snapshotService = service as unknown as { resolveDeliverySnapshot(tx: unknown, input: unknown): Promise<{ deliveryFee: { toNumber(): number } }> };
    const tx = { deliveryCustomer: { upsert: jest.fn().mockResolvedValue({ id: 'synthetic-customer' }) } };
    const snapshot = await snapshotService.resolveDeliverySnapshot(tx, {
      orderSubtotal, expectedDeliveryFee: quote.finalFee, customerPhone: '3000000001',
      deliveryReference: input.addressText, latitude: input.latitude, longitude: input.longitude,
      locationProvider: 'coordinates', locationConfidence: 'MEDIUM',
    });
    expect(quote.finalFee).toBe(fee);
    expect(snapshot.deliveryFee.toNumber()).toBe(fee);
  });
});
