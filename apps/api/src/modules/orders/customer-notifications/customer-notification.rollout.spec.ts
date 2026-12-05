import { orderCreatedWithinNoticeRollout, orderNoticeRolloutAllows } from './customer-notification.rollout';

describe('WhatsApp operator-notice launch fence and historical replay protection', () => {
  const oldEnabled = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
  const oldStart = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
  const now = new Date('2026-11-22T21:00:00.000Z');

  beforeEach(() => {
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = '2026-11-22T20:50:00.000Z';
  });

  afterAll(() => {
    if (oldEnabled === undefined) delete process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED;
    else process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = oldEnabled;
    if (oldStart === undefined) delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    else process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = oldStart;
  });

  it('accepts only an actual recent event after the explicit launch', () => {
    expect(orderNoticeRolloutAllows(new Date('2026-11-22T20:55:00Z'), now)).toBe(true);
    expect(orderNoticeRolloutAllows(new Date('2026-11-22T20:49:59Z'), now)).toBe(false);
  });

  it('blocks replay of historical deliveries and unknown aged results', () => {
    expect(orderNoticeRolloutAllows(new Date('2026-11-20T20:00:00Z'), now)).toBe(false);
    expect(orderNoticeRolloutAllows(new Date('2026-11-22T20:40:00Z'), now)).toBe(false);
    expect(orderNoticeRolloutAllows(new Date('invalid'), now)).toBe(false);
  });

  it('admits an order created after launch even if preparation took over 15 minutes, not a stale event', () => {
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = '2026-11-22T20:00:00.000Z';
    const created = new Date('2026-11-22T20:25:00Z');
    expect(orderCreatedWithinNoticeRollout(created, now)).toBe(true);
    expect(orderNoticeRolloutAllows(created, now)).toBe(false);
    expect(orderCreatedWithinNoticeRollout(new Date('2026-11-22T19:59:59Z'), now)).toBe(false);
  });

  it('fails closed without a valid explicit launch date, even if enabled', () => {
    delete process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
    expect(orderNoticeRolloutAllows(now, now)).toBe(false);
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = 'yesterday';
    expect(orderNoticeRolloutAllows(now, now)).toBe(false);
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = '2026-11-22T23:00:00Z';
    expect(orderNoticeRolloutAllows(now, now)).toBe(false);
  });

  it('fails closed for disabled channel or suspicious future event', () => {
    expect(orderNoticeRolloutAllows(new Date('2026-11-22T21:02:00Z'), now)).toBe(false);
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'false';
    expect(orderNoticeRolloutAllows(now, now)).toBe(false);
  });
});
