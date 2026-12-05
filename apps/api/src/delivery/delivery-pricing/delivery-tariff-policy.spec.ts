import { DeliveryPricingEngine } from './delivery-pricing.engine';
import { DeliveryPricingService } from './delivery-pricing.service';
import { defaultDeliveryTariffPolicy, resolveDeliveryTariffSnapshot, tariffUpdateSchema } from './delivery-tariff-policy';
import { SettingsService } from '../../modules/settings/settings.service';
import { SettingsController } from '../../modules/settings/settings.controller';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { canUpdatePublicSettingKey } from '../../modules/settings/public-settings';
import type { DeliveryContextResult } from '../providers/provider-types';

describe('versioned delivery tariffs', () => {
  const policy = () => defaultDeliveryTariffPolicy();
  it('preserves all historical defaults without a stored row', () => {
    const s = resolveDeliveryTariffSnapshot(null);
    expect(s.revision).toBe(0);
    expect(s.policy).toMatchObject({baseFare:5000,minFare:5000,maxAutoFare:15000,includedKm:1.5,pricePerExtraKm:1000,localFees:{condados:0,alborada:0}});
    expect(new DeliveryPricingEngine(s.policy).quote({addressText:'Alborada'})).toMatchObject({pricingStatus:'LOCAL_FREE',finalFee:0});
  });
  it('charges only the configured zone, and can return to free', () => {
    const p=policy();p.localFees.condados=2000;
    const e=new DeliveryPricingEngine(p);
    expect(e.quote({addressText:'Condados de la Alborada'})).toMatchObject({pricingStatus:'AUTO_PRICED',reasonCode:'LOCAL_FIXED_ZONE',finalFee:2000,canCheckout:true});
    expect(e.quote({addressText:'Alborada'})).toMatchObject({pricingStatus:'LOCAL_FREE',zoneLabel:'Alborada',finalFee:0});
    p.localFees.condados=0;
    expect(new DeliveryPricingEngine(p).quote({addressText:'Condados'}).finalFee).toBe(0);
  });
  it('blocks ambiguous or conflicting text when tariffs differ', () => {
    const p=policy();p.localFees.condados=2000;
    const e=new DeliveryPricingEngine(p);
    for(const req of [{addressText:'cerca de Condados'},{addressText:'Alborada',neighborhood:'Condados'}]){
      expect(e.quote(req)).toMatchObject({canCheckout:false,pricingStatus:'NEEDS_ADDRESS_CORRECTION'});
    }
  });
  it('never allows paid local tariff to override distance proof',()=>{
    const p=policy();p.localFees.condados=2000;
    const context={route:{distanceKm:42,durationMinutes:15,haversineReferenceKm:40},weather:{rainIntensity:'NONE'},geocoding:{},warnings:[]} as unknown as DeliveryContextResult;
    expect(new DeliveryPricingEngine(p).quote({addressText:'Condados',context})).toMatchObject({pricingStatus:'OUT_OF_COVERAGE',canCheckout:false});
  });
  it.each([-1,1.5,1000001])('rejects invalid currency amount %s', v=>{
    const p=policy();p.localFees.alborada=v;
    expect(tariffUpdateSchema.safeParse({expectedRevision:0,policy:p}).success).toBe(false);
  });
  it('rejects invalid rounding, malformed persisted state and unknown fields',()=>{
    expect(tariffUpdateSchema.safeParse({expectedRevision:0,policy:{...policy(),roundTo:0}}).success).toBe(false);
    expect(tariffUpdateSchema.safeParse({expectedRevision:0,policy:{...policy(),unexpected:true}}).success).toBe(false);
    expect(()=>resolveDeliveryTariffSnapshot({value:{}})).toThrow();
  });
  it('loads a fresh server policy and audits revision on each estimate',async()=>{
    const p=policy();p.localFees.alborada=2000;
    const read=jest.fn().mockResolvedValueOnce({value:{revision:1,policy:p}}).mockResolvedValueOnce({value:{revision:2,policy:policy()}});
    const audit=jest.fn().mockResolvedValue({id:'audit'});
    const service=new DeliveryPricingService(undefined,{setting:{findUnique:read},deliveryPricingAudit:{create:audit}} as never);
    const first=await service.estimate({addressText:'Alborada'});
    const second=await service.estimate({addressText:'Alborada'});
    expect(first.finalFee).toBe(2000);expect(second.finalFee).toBe(0);
    expect(first.breakdown).toEqual(expect.arrayContaining([expect.objectContaining({code:'TARIFF_POLICY_REVISION',metadata:{revision:1}})]));
    expect(read).toHaveBeenCalledTimes(2);expect(audit).toHaveBeenCalledTimes(2);
  });
  it('fails closed before calling providers if setting cannot be verified',async()=>{
    const external={resolveDeliveryContext:jest.fn()};
    const service=new DeliveryPricingService(external as never,{setting:{findUnique:jest.fn().mockRejectedValue(new Error('offline'))}} as never);
    await expect(service.estimate({addressText:'Alborada'})).rejects.toMatchObject({status:503});
    expect(external.resolveDeliveryContext).not.toHaveBeenCalled();
  });
  it('reserves policy key from generic settings and requires admin permission',()=>{
    expect(canUpdatePublicSettingKey('delivery.tariff-policy')).toBe(false);
    const method=SettingsController.prototype.updateDeliveryTariffPolicy;
    expect(Reflect.getMetadata(ROLES_KEY,method)).toEqual(['admin']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY,method)).toEqual(['settings.update']);
  });
  it('writes one audited revision under transaction and rejects stale edit',async()=>{
    let row: {value:unknown}|null=null;
    const write=jest.fn(async (args:{create:{value:unknown}})=>{row={value:args.create.value};});
    const tx={ $queryRaw:jest.fn(),setting:{findUnique:jest.fn(async()=>row),upsert:write}};
    const audit={log:jest.fn()};
    const prisma={$transaction:jest.fn(async(fn:(arg:typeof tx)=>unknown)=>fn(tx))};
    const svc=new SettingsService(prisma as never,audit as never);
    const p=policy();p.localFees.alborada=2000;
    expect(await svc.updateDeliveryTariffPolicy({expectedRevision:0,policy:p},'actor')).toMatchObject({revision:1});
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({userId:'actor',action:'DELIVERY_TARIFF_POLICY_UPDATED',oldValues:expect.objectContaining({revision:0}),newValues:expect.objectContaining({revision:1})}),tx);
    await expect(svc.updateDeliveryTariffPolicy({expectedRevision:0,policy:policy()},'actor')).rejects.toMatchObject({status:409});
    expect(write).toHaveBeenCalledTimes(1);expect(audit.log).toHaveBeenCalledTimes(1);
  });
});
