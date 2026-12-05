import { createHash } from 'node:crypto';
import { isApprovedOperationalTestRecipient, isOperationalOrderNoticeRecipient, allowsManualOrderConversationLookup } from './customer-notification.pilot-guard';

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


describe('commercial admission does not extend local pilot authority', () => {
  const keys=['NODE_ENV','WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED','WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED','WHATSAPP_QR_ALLOW_REAL_SEND','WHATSAPP_ORDER_EVENT_NOTICES_ENABLED','WHATSAPP_ORDER_NOTICES_STARTED_AT','WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256'] as const;
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  afterEach(()=>{for(const key of keys){const value=previous[key];if(value===undefined)delete process.env[key];else process.env[key]=value;}});
  it('allows a fresh commercial order, rejects historical orders and never accepts group addresses',()=>{
    Object.assign(process.env,{NODE_ENV:'production',WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED:'true',WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED:'false',WHATSAPP_QR_ALLOW_REAL_SEND:'false',
      WHATSAPP_ORDER_EVENT_NOTICES_ENABLED:'true',WHATSAPP_ORDER_NOTICES_STARTED_AT:new Date(Date.now()-3600000).toISOString()});
    delete process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256;
    expect(isOperationalOrderNoticeRecipient('3000002999')).toBe(true);
    expect(isOperationalOrderNoticeRecipient('573000002999@g.us')).toBe(false);
    expect(allowsManualOrderConversationLookup({createdAt:new Date(Date.now()-1800000),customerPhone:'3000002999'})).toBe(true);
    expect(allowsManualOrderConversationLookup({createdAt:new Date(Date.now()-7200000),customerPhone:'3000002999'})).toBe(false);
    process.env.NODE_ENV='test';
    expect(isOperationalOrderNoticeRecipient('3000002999')).toBe(false);
  });
});
