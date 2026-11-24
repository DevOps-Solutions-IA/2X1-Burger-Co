import type { PrismaService } from '../../prisma/prisma.service';
import { DeliveryOriginSettingsService, normalizeDeliveryOriginSetting } from './delivery-origin-settings.service';

describe('DeliveryOriginSettingsService', () => {
  const findUnique = jest.fn();
  const service = new DeliveryOriginSettingsService({
    setting: { findUnique },
  } as unknown as PrismaService);
  const originalLat = process.env.DELIVERY_ORIGIN_LAT;
  const originalLng = process.env.DELIVERY_ORIGIN_LNG;
  const originalLabel = process.env.DELIVERY_ORIGIN_LABEL;
  const originalAddress = process.env.DELIVERY_ORIGIN_ADDRESS;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.DELIVERY_ORIGIN_LAT;
    delete process.env.DELIVERY_ORIGIN_LNG;
    delete process.env.DELIVERY_ORIGIN_LABEL;
    delete process.env.DELIVERY_ORIGIN_ADDRESS;
  });

  afterAll(() => {
    restore('DELIVERY_ORIGIN_LAT', originalLat);
    restore('DELIVERY_ORIGIN_LNG', originalLng);
    restore('DELIVERY_ORIGIN_LABEL', originalLabel);
    restore('DELIVERY_ORIGIN_ADDRESS', originalAddress);
  });

  it('uses the saved complete origin as the single effective source', async () => {
    findUnique.mockResolvedValue({ value: {
      latitude: 3.2546323, longitude: -76.5565635, label: '2X1 Burger Co', address: 'Cra 22 # 8A SUR - 04 Local 3',
    } });
    process.env.DELIVERY_ORIGIN_LAT = '3.2606';
    process.env.DELIVERY_ORIGIN_LNG = '-76.5397';

    await expect(service.resolve()).resolves.toEqual({
      latitude: 3.2546323, longitude: -76.5565635, label: '2X1 Burger Co',
      address: 'Cra 22 # 8A SUR - 04 Local 3', configured: true, source: 'settings',
    });
  });

  it('uses environment values only when no persisted setting exists', async () => {
    findUnique.mockResolvedValue(null);
    process.env.DELIVERY_ORIGIN_LAT = '3.2546323';
    process.env.DELIVERY_ORIGIN_LNG = '-76.5565635';
    process.env.DELIVERY_ORIGIN_ADDRESS = 'Local address';

    await expect(service.resolve()).resolves.toEqual({
      latitude: 3.2546323, longitude: -76.5565635, label: '2X1 Burger Co',
      address: 'Local address', configured: true, source: 'environment',
    });
  });

  it('fails closed on a persisted partial or invalid pair instead of falling back to environment', async () => {
    findUnique.mockResolvedValue({ value: { latitude: 3.2546323, longitude: null } });
    process.env.DELIVERY_ORIGIN_LAT = '3.2606';
    process.env.DELIVERY_ORIGIN_LNG = '-76.5397';

    await expect(service.resolve()).resolves.toMatchObject({
      latitude: null, longitude: null, configured: false, source: 'invalid',
    });
  });

  it('does not accept one missing coordinate or coordinates outside geographic ranges', () => {
    expect(() => normalizeDeliveryOriginSetting({ latitude: 3.25, longitude: null })).toThrow();
    expect(() => normalizeDeliveryOriginSetting({ latitude: 91, longitude: -76 })).toThrow();
    expect(() => normalizeDeliveryOriginSetting({ latitude: 3, longitude: -181 })).toThrow();
  });

  it('allows explicitly clearing both coordinates without restoring environment defaults', async () => {
    findUnique.mockResolvedValue({ value: { latitude: null, longitude: null, label: '2X1 Burger Co', address: '' } });
    process.env.DELIVERY_ORIGIN_LAT = '3.2606';
    process.env.DELIVERY_ORIGIN_LNG = '-76.5397';

    await expect(service.resolve()).resolves.toMatchObject({
      latitude: null, longitude: null, configured: false, source: 'settings',
    });
  });

  it('fails closed if the settings database cannot be read', async () => {
    findUnique.mockRejectedValue(new Error('database unavailable'));
    process.env.DELIVERY_ORIGIN_LAT = '3.2546323';
    process.env.DELIVERY_ORIGIN_LNG = '-76.5565635';

    await expect(service.resolve()).resolves.toMatchObject({
      latitude: null, longitude: null, configured: false, source: 'unavailable',
    });
  });
});

function restore(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
