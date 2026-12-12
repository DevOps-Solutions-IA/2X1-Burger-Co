import { deliveryNeighborhoodCatalog, findDeliveryNeighborhood } from './delivery-neighborhood-catalog';
import { DeliveryPricingEngine } from './delivery-pricing.engine';
const engine = new DeliveryPricingEngine();
describe('Owner Jamundi catalog and explicit fee adjustment', () => {
  it('contains every approved entry and no invented zone 10 amount', () => {
    expect(deliveryNeighborhoodCatalog).toHaveLength(138);
    expect(new Set(deliveryNeighborhoodCatalog.map(row => row.name)).size).toBe(138);
    expect(Array.from({length: 10}, (_, i) => deliveryNeighborhoodCatalog.filter(row => row.zone === i + 1).length))
      .toEqual([6,18,34,13,8,24,10,14,9,2]);
    expect(deliveryNeighborhoodCatalog.filter(row => row.zone === 10).map(row => row.fee)).toEqual([null,null]);
  });
  it.each(deliveryNeighborhoodCatalog.filter(row => row.fee !== null))('prices $name at $fee independently of weather and subtotal', row => {
    expect(engine.quote({ catalogNeighborhood: row.name, addressText: row.name, orderSubtotal: 100000, weatherMode: 'HEAVY' }))
      .toMatchObject({ finalFee: row.fee, suggestedFee: row.fee, canCheckout: true, manualEdited: false });
  });
  it.each([4000,6000,7000,0])('accepts an explicitly confirmed final fee of %i', fee => {
    const quote = engine.quote({ catalogNeighborhood: 'Anturios', addressText: 'Anturios', catalogManualFee: fee, catalogManualReason: 'Ajuste comercial' });
    expect(quote).toMatchObject({ suggestedFee: 5000, finalFee: fee, manualEdited: true, canCheckout: true });
    expect(quote.breakdown.reduce((sum,row) => sum + row.amount,0)).toBe(fee);
  });
  it.each(['Alborada 1 y 2','Alegra'])('requires a manual amount in zone 10: %s', name => {
    expect(engine.quote({ catalogNeighborhood: name, addressText: name })).toMatchObject({ canCheckout: false, finalFee: null });
    expect(engine.quote({ catalogNeighborhood: name, addressText: name, catalogManualFee: 8000, catalogManualReason: 'Confirmación de caja' }))
      .toMatchObject({ suggestedFee: null, finalFee: 8000, canCheckout: true, manualEdited: true });
  });
  it.each([-1,1.5,1000001,NaN,Infinity])('rejects an invalid manual fee %s', fee => {
    expect(engine.quote({ catalogNeighborhood: 'Anturios', addressText: 'Anturios', catalogManualFee: fee, catalogManualReason: 'Ajuste' }).canCheckout).toBe(false);
  });
  it('rejects missing reasons, invalid or conflicting neighborhoods and missing address', () => {
    expect(engine.quote({ catalogNeighborhood: 'Anturios', addressText: 'Anturios', catalogManualFee: 4000 }).canCheckout).toBe(false);
    expect(engine.quote({ catalogNeighborhood: 'unknown', addressText: 'Alborada' }).canCheckout).toBe(false);
    expect(engine.quote({ catalogNeighborhood: 'Anturios', addressText: 'Ciudad Country' }).canCheckout).toBe(false);
    expect(engine.quote({ catalogNeighborhood: 'Anturios' }).canCheckout).toBe(false);
    expect(findDeliveryNeighborhood('  BAMBU ')).toMatchObject({ fee: 6000 });
    expect(findDeliveryNeighborhood('Acacias del Castillo')).toMatchObject({ fee: 15000 });
    expect(findDeliveryNeighborhood('Acacias')).toMatchObject({ fee: 7000 });
  });
});
