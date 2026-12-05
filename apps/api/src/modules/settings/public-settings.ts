// Only ordinary business configuration belongs to the generic settings API.
export const PUBLIC_SETTING_KEYS = [
  'business.profile', 'pos.defaults', 'reports.daily-close', 'printing.thermal',
  'delivery.origin', 'whatsapp.closing-summary', 'kitchen.timing',
] as const;

export function isPublicSettingKey(key: string): boolean {
  return PUBLIC_SETTING_KEYS.some(allowed => allowed === key);
}

export function canUpdatePublicSettingKey(key: string): boolean {
  return isPublicSettingKey(key) && key !== 'whatsapp.closing-summary';
}
