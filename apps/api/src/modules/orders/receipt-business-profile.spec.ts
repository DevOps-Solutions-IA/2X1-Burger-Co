import { resolveReceiptBusinessProfile } from './receipt-business-profile';

describe('Owner-confirmed public receipt identity', () => {
  it('uses the exact supplied public NIT, email, delivery phone and address instead of seed placeholders', () => {
    expect(resolveReceiptBusinessProfile({ name: '2x1 Burger Co', address: 'Bogota, Colombia', phone: '+57 3000000000' }))
      .toEqual({ name: '2x1 Burger Co', address: 'Cra 22 # 8A SUR - 04 Local 3',
        phone: '3146465414', taxId: '902083395', email: '2x1bugerco@gmail.com' });
  });

  it('keeps explicit configured business identity and never mutates the stored profile', () => {
    const profile = { name: 'Configured business', address: 'Verified address', phone: 'controlled-phone',
      nit: 'verified-nit', email: 'verified@example.invalid', logoUrl: '/approved-logo.png' };
    const before = JSON.stringify(profile);
    expect(resolveReceiptBusinessProfile(profile)).toMatchObject({ address: 'Verified address',
      phone: 'controlled-phone', taxId: 'verified-nit', email: 'verified@example.invalid' });
    expect(JSON.stringify(profile)).toBe(before);
  });
});
