import { createHash } from 'node:crypto';
import { isApprovedOperationalTestRecipient } from './customer-notification.pilot-guard';

describe('WhatsApp operational pilot: only the exact authorized destination', () => {
  const before = process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
  afterAll(() => {
    if (before === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
    else process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = before;
  });
  const allowed = '573000001999';
  const hash = createHash('sha256').update(allowed).digest('hex');

  it('blocks any send when the pilot number is absent or malformed', () => {
    delete process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
    expect(isApprovedOperationalTestRecipient(allowed)).toBe(false);
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = 'dummy';
    expect(isApprovedOperationalTestRecipient(allowed)).toBe(false);
  });

  it('matches equivalent exact Colombian test number representations', () => {
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = hash;
    expect(isApprovedOperationalTestRecipient(allowed)).toBe(true);
    expect(isApprovedOperationalTestRecipient('+57 300 000 1999')).toBe(true);
    expect(isApprovedOperationalTestRecipient('3000001999')).toBe(true);
  });

  it('rejects every other recipient, unrecognized number, group, untrusted user data', () => {
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = hash;
    for (const phone of ['3000002999', '573000002999', '3000001998', '0', '', null, undefined,
      '573000001999@g.us', '3000001999x2']) {
      expect(isApprovedOperationalTestRecipient(phone)).toBe(false);
    }
  });
});
