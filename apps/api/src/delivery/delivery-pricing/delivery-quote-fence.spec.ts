import { assertExpectedDeliveryFee } from './delivery-quote-fence';

describe('delivery quote acknowledgement fence', () => {
  it.each([[8000, 9000], [0, 5000], [5000, null], [-1, -1], [NaN, 5000]])('rejects changed or invalid acknowledgement %s/%s', (expected, actual) => {
    expect(() => assertExpectedDeliveryFee(expected!, actual)).toThrow('La tarifa cambió');
  });
  it('accepts an equal server quote including free delivery and legacy callers without acknowledgement', () => {
    expect(() => assertExpectedDeliveryFee(0, 0)).not.toThrow();
    expect(() => assertExpectedDeliveryFee(8000, 8000)).not.toThrow();
    expect(() => assertExpectedDeliveryFee(undefined, 8000)).not.toThrow();
  });
  it('uses a retryable validation rejection rather than a revision-conflict/reload-required signal', () => {
    try { assertExpectedDeliveryFee(5000, 6000); } catch (error) {
      expect((error as { getStatus(): number }).getStatus()).toBe(422);
    }
  });
});
