import { redactSensitiveText } from '../sofia/privacy/sofia-pii-redaction';

// Treat phone-like digit runs conservatively, including international formats.
// Normalize before redaction and truncate only after redaction to avoid leaking prefixes.
const PHONE_LIKE = /(?:\+[\s]*)?\(?\p{Nd}(?:[\s()./–—-]*\p{Nd}){6,}\)?/gu;

export function safeWhatsappGroupLabel(value: string): string {
  const normalized = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ');
  return (redactSensitiveText(normalized) ?? '')
    .replace(PHONE_LIKE, '[telefono-redactado]')
    .trim()
    .slice(0, 100);
}
