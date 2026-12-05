import { createHash } from 'node:crypto';
import { deterministicNotificationHash } from '../../notifications/domain';
import { pickupCustomerMessage, deliveryOnTheWayMessage } from '../../orders/customer-notifications/customer-notification.copy';
import { WhatsappTransactionalDocumentService } from './whatsapp-transactional-document.service';

describe('last mile WhatsApp SERVIDA transport pilot fence', () => {
  const before = {
    enabled: process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED,
    start: process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT,
    hash: process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256,
  };
  const servedAt = new Date();
  const order = {
    id: 'order-test', type: 'TAKEAWAY', status: 'SERVED', revision: 4,
    servedAt, kitchenPendingSince: null,
    customerPhone: '3000001999', customerName: 'Carlos Pérez',
    assignedRiderId: null, deliveryDispatchedAt: null,
  };
  const factEnvelope = {
    usage: 'orderReady', orderRevision: 4, body: pickupCustomerMessage(order.customerName),
  };
  const intent = {
    id: 'notice-1', status: 'COMMAND_PENDING', channel: 'WHATSAPP', purpose: 'SERVICE',
    eventType: 'READY_FOR_PICKUP', policyOutcome: 'ALLOWED',
    aggregateType: 'ORDER_CUSTOMER_NOTIFICATION', aggregateId: order.id,
    aggregateVersion: 4, factEnvelope, factHash: deterministicNotificationHash(factEnvelope),
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    orderTicket: { findUnique: jest.fn().mockImplementation(async () => order) },
    notificationIntent: { findUnique: jest.fn().mockImplementation(async () => intent) },
  };
  const service = new WhatsappTransactionalDocumentService({} as never, {} as never);
  const check = () => service.assertCurrentForIntent(intent as never, tx as never);

  beforeEach(() => {
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(servedAt.getTime() - 1000).toISOString();
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 =
      createHash('sha256').update('573000001999').digest('hex');
  });
  afterAll(() => {
    for (const [key, value] of Object.entries({
      WHATSAPP_ORDER_EVENT_NOTICES_ENABLED: before.enabled,
      WHATSAPP_ORDER_NOTICES_STARTED_AT: before.start,
      WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256: before.hash,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('rejects real sending when feature is disabled', async () => {
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'false';
    await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
  });
  it('rejects a different pilot phone even if the stored source was approved', async () => {
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 =
      createHash('sha256').update('573000002999').digest('hex');
    await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
  });
  it('rejects altered message body at last mile', async () => {
    const oldBody = intent.factEnvelope.body;
    const oldHash = intent.factHash;
    try {
      intent.factEnvelope.body = 'INVALID';
      intent.factHash = deterministicNotificationHash(intent.factEnvelope);
      await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
    } finally {
      intent.factEnvelope.body = oldBody;
      intent.factHash = oldHash;
    }
  });
  it('rejects stale kitchen events even if an outbound was formerly authorized', async () => {
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = new Date(servedAt.getTime() + 1000).toISOString();
    await expect(check()).rejects.toThrow('NOTIFICATION_PILOT_SOURCE_NOT_CURRENT');
  });
  it('reaches the existing recipient-verification fence only when pilot checks pass', async () => {
    await expect(check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
  });
  it('validates the SERVIDA delivery departure without pretending the rider workflow was changed', async () => {
    const originalOrder = { ...order };
    const originalIntent = { ...intent };
    try {
      Object.assign(order, { type: 'DELIVERY' });
      intent.eventType = 'IN_TRANSIT';
      intent.factEnvelope = { usage: 'deliveryDispatch', orderRevision: 4, body: deliveryOnTheWayMessage(order.customerName) };
      intent.factHash = deterministicNotificationHash(intent.factEnvelope);
      await expect(check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
      order.revision = 5;
      await expect(check()).rejects.toThrow('DELIVERY_KITCHEN_DEPARTURE_STALE');
      order.revision = 4;
      Object.assign(order, { deliveryWorkflowStatus: 'DELIVERED' });
      await expect(check()).rejects.toThrow('DELIVERY_KITCHEN_DEPARTURE_STALE');
    } finally {
      Reflect.deleteProperty(order, 'deliveryWorkflowStatus');
      Object.assign(order, originalOrder);
      Object.assign(intent, originalIntent);
    }
  });

});

describe('fresh manual POS last-mile binding is revalidated against the exact intent', () => {
  const envKeys = ['WHATSAPP_ORDER_EVENT_NOTICES_ENABLED', 'WHATSAPP_ORDER_NOTICES_STARTED_AT', 'WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256'] as const;
  const old = Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));
  beforeEach(()=>{
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED='true';
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT=new Date(Date.now()-60_000).toISOString();
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256=createHash('sha256').update('573000001999').digest('hex');
  });
  afterEach(()=>{for(const k of envKeys){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}});
  function setupManual(type='TAKEAWAY') {
    const order={id:'order-1',type,status:'SERVED',revision:5,createdAt:new Date(),servedAt:new Date(),kitchenPendingSince:null,
      customerPhone:'3000001999',customerName:'Cliente',whatsappDeliveryOrder:null,orderCheckout:null,deliveryWorkflowStatus:null};
    const account={id:'account-1',provider:'qr_gateway',status:'VERIFIED_RECEIVE_ONLY'};
    const conv={id:'conv-1',phone:'573000001999',customerId:'customer-1',provider:'qr_gateway',handoffVersion:3,
      messages:[{provider:'qr_gateway',providerMessageId:'inbound-1'}],outboundMessages:[]};
    const factEnvelope={usage:type==='TAKEAWAY'?'orderReady':'deliveryDispatch',orderRevision:5,
      body:type==='TAKEAWAY'?pickupCustomerMessage(order.customerName):deliveryOnTheWayMessage(order.customerName),
      conversationId:conv.id,accountId:account.id,expectedConversationVersion:3,
      recipientIdentityHash:createHash('sha256').update(conv.phone).digest('hex')};
    const intent={id:'notice-1',status:'COMMAND_PENDING',channel:'WHATSAPP',purpose:'SERVICE',policyOutcome:'ALLOWED',
      eventType:type==='TAKEAWAY'?'READY_FOR_PICKUP':'IN_TRANSIT',aggregateType:'ORDER_CUSTOMER_NOTIFICATION',aggregateId:order.id,
      aggregateVersion:5,conversationId:conv.id,customerId:conv.customerId,factEnvelope,factHash:deterministicNotificationHash(factEnvelope)};
    const tx={$queryRaw:jest.fn().mockResolvedValue([]),orderTicket:{findUnique:jest.fn().mockResolvedValue(order)},
      notificationIntent:{findUnique:jest.fn().mockResolvedValue(intent)},whatsappConversation:{findMany:jest.fn().mockResolvedValue([conv])},
      whatsappInboundEvent:{findMany:jest.fn().mockResolvedValue([{account}])}};
    const service=new WhatsappTransactionalDocumentService({} as never,{} as never);
    return {order,conv,intent,tx,check:()=>service.assertCurrentForIntent(intent as never,tx as never)};
  }
  it.each(['TAKEAWAY','DELIVERY'])('accepts the exact bound %s intent without any guessed SOFIA relationship',async type=>{
    const h=setupManual(type);await expect(h.check()).resolves.toBeUndefined();
  });
  it('rejects a changed handoff, ambiguity, missing inbound proof and an older order',async()=>{
    const h=setupManual();
    h.conv.handoffVersion=4;await expect(h.check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
    h.conv.handoffVersion=3;
    h.tx.whatsappConversation.findMany.mockResolvedValueOnce([h.conv,{...h.conv,id:'other'}]);
    await expect(h.check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
    h.tx.whatsappInboundEvent.findMany.mockResolvedValueOnce([]);
    await expect(h.check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
    h.order.createdAt=new Date(Date.now()-3600_000);
    await expect(h.check()).rejects.toThrow('NOTIFICATION_CANONICAL_RECIPIENT_STALE');
  });
});
