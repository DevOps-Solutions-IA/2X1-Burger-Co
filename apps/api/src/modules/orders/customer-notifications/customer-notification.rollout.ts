/** A scoped kill switch for operator-triggered service notices.
 *
 * Disabled by default, separate from SOFIA. A rollout MUST name a precise
 * start instant. Prevents newly enabled workers from replaying old deliveries.
 */
const MAX_EVENT_AGE_MS = 15 * 60_000;
const FUTURE_CLOCK_TOLERANCE_MS = 60_000;

function withinRollout(eventAt: Date, now: Date, requireRecentEvent: boolean): boolean {
  if (process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED !== 'true') return false;
  const start = process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT;
  if (!start || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(start)) {
    return false;
  }
  const startMillis = Date.parse(start);
  const atMillis = eventAt.getTime();
  const nowMillis = now.getTime();
  return [startMillis, atMillis, nowMillis].every(Number.isFinite)
    && startMillis <= nowMillis
    && atMillis >= startMillis
    && atMillis <= nowMillis + FUTURE_CLOCK_TOLERANCE_MS
    && (!requireRecentEvent || nowMillis - atMillis <= MAX_EVENT_AGE_MS);
}


export function orderNoticeRolloutAllows(eventAt: Date, now = new Date()): boolean {
  return withinRollout(eventAt, now, true);
}

// A current order can take longer than the notification delivery window.
export function orderCreatedWithinNoticeRollout(createdAt: Date, now = new Date()): boolean {
  return withinRollout(createdAt, now, false);
}
