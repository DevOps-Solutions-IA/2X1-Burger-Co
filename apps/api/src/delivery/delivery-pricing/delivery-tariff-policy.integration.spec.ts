import { PrismaService } from '../../prisma/prisma.service';
import { SettingsService } from '../../modules/settings/settings.service';
import { DeliveryPricingService } from './delivery-pricing.service';
import { defaultDeliveryTariffPolicy, DELIVERY_TARIFF_KEY } from './delivery-tariff-policy';

describe('delivery tariff policy PostgreSQL transaction', () => {
  let prisma: PrismaService;
  let service: SettingsService;
  const audit = { log: jest.fn() };
  beforeAll(async () => {
    const target = new URL(process.env.DATABASE_URL ?? '');
    if (process.env.NODE_ENV !== 'test' || target.pathname !== '/pos_global_adjustment_tariffs_test') {
      throw new Error('Dedicated tariff QA database required');
    }
    prisma = new PrismaService();
    await prisma.$connect();
    service = new SettingsService(prisma, audit as never);
  });
  afterAll(async () => { await prisma?.$disconnect(); });
  it('serializes concurrent creation and never loses the winner', async () => {
    const a = defaultDeliveryTariffPolicy(); a.localFees.condados = 2000;
    const b = defaultDeliveryTariffPolicy(); b.localFees.alborada = 3000;
    const results = await Promise.allSettled([
      service.updateDeliveryTariffPolicy({ expectedRevision: 0, policy: a }, 'fixture-actor'),
      service.updateDeliveryTariffPolicy({ expectedRevision: 0, policy: b }, 'fixture-actor'),
    ]);
    expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    const reject = results.find(x => x.status === 'rejected') as PromiseRejectedResult;
    expect(reject.reason).toMatchObject({status:409});
    expect(await prisma.setting.count({where:{key:DELIVERY_TARIFF_KEY}})).toBe(1);
    expect((await service.getDeliveryTariffPolicy()).revision).toBe(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });
  it('rolls back the policy if audit fails and preserves the previous revision', async () => {
    const before = await service.getDeliveryTariffPolicy();
    audit.log.mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(service.updateDeliveryTariffPolicy({expectedRevision:before.revision,policy:defaultDeliveryTariffPolicy()},'fixture-actor')).rejects.toThrow('audit unavailable');
    expect(await service.getDeliveryTariffPolicy()).toEqual(before);
  });
  it('reads persisted fees on new estimates and preserves previous audit evidence', async () => {
    const before = await service.getDeliveryTariffPolicy();
    const p = defaultDeliveryTariffPolicy(); p.localFees.condados=2500;
    const after = await service.updateDeliveryTariffPolicy({expectedRevision:before.revision,policy:p},'fixture-actor');
    const quotes = new DeliveryPricingService(undefined,prisma);
    const paid = await quotes.estimate({addressText:'Condados'});
    expect(paid.finalFee).toBe(2500);expect(paid.auditId).toBeTruthy();
    await service.updateDeliveryTariffPolicy({expectedRevision:after.revision,policy:defaultDeliveryTariffPolicy()},'fixture-actor');
    const free = await quotes.estimate({addressText:'Condados'});
    expect(free.finalFee).toBe(0);
    const preserved = await prisma.deliveryPricingAudit.findUnique({where:{id:paid.auditId!}});
    expect(Number(preserved?.finalFee)).toBe(2500);
  });
});
