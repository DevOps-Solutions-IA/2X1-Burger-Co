import { DeliveryPricingEngine } from './delivery-pricing.engine';
import { matchLocalZone } from '../providers/local-zone-match';

// Recovered from 4f03d797. The current engine no longer exposes the historical
// structural-completeness helper. Its former assertions are checked at the
// authoritative pricing/checkout boundary instead. All original cases remain.
describe('A51/A52 — LOCAL_FREE cross-field ambiguous-prefix bypass ("cerca" split across fields) — FIXED, permanent regression', () => {
  it('single-field "cerca de alborada" is correctly detected as ambiguous (baseline, matches existing regression suite)', () => {
    const result = matchLocalZone({ addressText: 'cerca de alborada' });
    expect(result.ambiguous).toBe(true);
    expect(result.matched).toBe(false);
  });

  it('FIXED: identical semantic content split across neighborhood+reference fields is now correctly detected as ambiguous', () => {
    const input = { neighborhood: 'alborada', reference: 'cerca' };

    const zoneMatch = matchLocalZone(input);
    expect(zoneMatch.ambiguous).toBe(true);
    expect(zoneMatch.matched).toBe(false);

    const result = new DeliveryPricingEngine().quote(input);
    // The ambiguity marker word "cerca" is no longer misread as genuine descriptive content once a
    // zone alias is present in another field.
    expect(result.canCheckout).toBe(false);
    expect(result.finalFee).toBeNull();
  });

  it('FIXED end-to-end through the real, unmocked DeliveryPricingEngine: the cross-field split now fails closed to NEEDS_ADDRESS_CORRECTION, matching the single-field behavior', () => {
    const engine = new DeliveryPricingEngine();

    const result = engine.quote({ neighborhood: 'alborada', reference: 'cerca' });

    expect(result.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.finalFee).toBeNull();
    expect(result.requiresManualQuote).toBe(true);
    expect(result.status).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.reasonCode).toBe('LOCAL_ZONE_AMBIGUOUS');
    expect(result.canCheckout).toBe(false);
    expect(result.requiresAddressCorrection).toBe(true);
    expect(result.warnings).toContain('LOCAL_ZONE_AMBIGUOUS');
  });

  it('FIXED: bypass also previously reachable via addressText+reference split (not neighborhood-specific) — now blocked', () => {
    const engine = new DeliveryPricingEngine();
    const result = engine.quote({ addressText: 'alborada', reference: 'cerca' });

    expect(result.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.canCheckout).toBe(false);
    expect(result.requiresManualQuote).toBe(true);
    expect(result.warnings).toContain('LOCAL_ZONE_AMBIGUOUS');
  });

  it.each(['por', 'via', 'vía'])(
    'FIXED: the same cross-field bypass pattern for the other ambiguous-prefix words ("%s") is now blocked',
    (prefixWord) => {
      const zoneMatch = matchLocalZone({ neighborhood: 'condados', reference: prefixWord });
      expect(zoneMatch.ambiguous).toBe(true);
      expect(zoneMatch.matched).toBe(false);
    },
  );

  // --- Additional generalization variants (beyond A51's original 7 cases) -----------------------

  it('GENERALIZATION: a 3-way field split ("cerca" in addressText, connector "de" in neighborhood, alias in reference) is still caught', () => {
    const zoneMatch = matchLocalZone({ addressText: 'cerca', neighborhood: 'de', reference: 'alborada' });
    expect(zoneMatch.ambiguous).toBe(true);
    expect(zoneMatch.matched).toBe(false);

    const result = new DeliveryPricingEngine().quote({
      addressText: 'cerca',
      neighborhood: 'de',
      reference: 'alborada',
    });
    expect(result.canCheckout).toBe(false);
    expect(result.finalFee).toBeNull();
  });

  it('GENERALIZATION: the "al lado" marker phrase (from "al lado de") split across fields is also caught, for the "condados" alias', () => {
    const zoneMatch = matchLocalZone({ neighborhood: 'condados', reference: 'al lado' });
    expect(zoneMatch.ambiguous).toBe(true);
    expect(zoneMatch.matched).toBe(false);

    const engine = new DeliveryPricingEngine();
    const result = engine.quote({ neighborhood: 'condados', reference: 'al lado' });
    expect(result.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.canCheckout).toBe(false);
  });

  // --- Positive controls: legitimate, non-ambiguous uses of the same words must NOT be flagged ---

  it('POSITIVE CONTROL: "casa cerca del parque" with no zone-alias word anywhere in the input stays non-ambiguous', () => {
    const zoneMatch = matchLocalZone({ addressText: 'casa cerca del parque azul' });
    expect(zoneMatch.ambiguous).toBe(false);
  });

  it('POSITIVE CONTROL: a field pairing the marker with genuine landmark content (not a bare marker) stays non-ambiguous and structurally complete, even with the alias in another field', () => {
    const zoneMatch = matchLocalZone({ addressText: 'Alborada', reference: 'cerca del parque azul' });
    expect(zoneMatch.ambiguous).toBe(false);
    expect(zoneMatch.matched).toBe(true);

    const result = new DeliveryPricingEngine().quote({
      addressText: 'Alborada',
      reference: 'cerca del parque azul',
    });
    expect(result.pricingStatus).toBe('LOCAL_FREE');
    expect(result.canCheckout).toBe(true);
    expect(result.finalFee).toBe(0);
  });

  it('POSITIVE CONTROL: real, unmocked engine still grants LOCAL_FREE + canCheckout for a genuinely complete zone + landmark address', () => {
    const engine = new DeliveryPricingEngine();
    const result = engine.quote({ addressText: 'Alborada', reference: 'casa esquinera porton azul' });

    expect(result.pricingStatus).toBe('LOCAL_FREE');
    expect(result.finalFee).toBe(0);
    expect(result.requiresManualQuote).toBe(false);
    expect(result.status).toBe('LOCAL_FREE');
    expect(result.reasonCode).toBe('LOCAL_FREE_ZONE');
    expect(result.canCheckout).toBe(true);
  });
});
