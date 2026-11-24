import type { Prisma } from '@prisma/client';
import { redactSensitiveText } from '../sofia/privacy/sofia-pii-redaction';

// Sanitize only the TV read model. Never rewrite stored preparation instructions.
export function kitchenTvNote(value: string | null, customerName?: string | null): string | null {
  if (!value) return null;
  let text = value.replace(/^(?:Checkout |Origen: |Reabierta: |Restaurada desde |Convertida a comanda: )[^\r\n]*(?:\r?\n|$)/gm, '');
  if (customerName?.trim()) {
    const escapedName = customerName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escapedName, 'giu'), '[cliente]');
  }
  text = text
    .replace(/\$\s*\d[\d.,]*(?:\s*COP\b)?|\bCOP\s*\d[\d.,]*|\b\d[\d.,]*\s*COP\b/gi, '[importe-redactado]')
    .replace(/(?<!\d)(?:\+?57[\s.-]*)?(?:\(?60\d\)?[\s.-]*)?\d{3}[\s.-]*\d{4}(?!\d)/g, '[telefono-redactado]');
  return redactSensitiveText(text)?.trim() || null;
}

export function kitchenTvModifiers(value: Prisma.JsonValue, customerName?: string | null): Prisma.JsonValue {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const label = typeof item.label === 'string' ? item.label : typeof item.name === 'string' ? item.name
      : typeof item.ingredient === 'string' ? item.ingredient : null;
    if (!label) return [];
    const quantity = typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0
      ? `${item.quantity} x ` : '';
    const instruction = item.kind === 'REMOVE' && !/^sin\s/i.test(label) ? `Sin ${label}`
      : item.kind === 'ADD' ? `Agregar ${quantity}${label}` : label;
    return [{ label: kitchenTvNote(instruction, customerName) ?? '' }];
  });
}
