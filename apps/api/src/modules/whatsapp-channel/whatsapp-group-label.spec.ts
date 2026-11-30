import { safeWhatsappGroupLabel } from './whatsapp-group-label';

describe('Privacy-safe WhatsApp group labels', () => {
  it.each([
    '300 123 4567',
    '+57 (300) 123-4567',
    '+1 (202) 555-0123',
    '３０１１２３４５６７',
    '300\u200b123\u200b4567',
    '٢٠٢٥٥٥٠١٢٣',
  ])('redacts phone-like data: %s', (phone) => {
    expect(safeWhatsappGroupLabel('Cierre ' + phone)).toBe('Cierre [telefono-redactado]');
  });

  it('redacts before the length limit and is idempotent', () => {
    const result = safeWhatsappGroupLabel('A'.repeat(95) + ' 3001234567');
    expect(result).toHaveLength(100);
    expect(result).not.toMatch(/\d/);
    expect(safeWhatsappGroupLabel(result)).toBe(result);
  });

  it('preserves normal operational group names and short table numbers', () => {
    expect(safeWhatsappGroupLabel('  Cierre nocturno · Mesa 12  ')).toBe('Cierre nocturno · Mesa 12');
  });
});
