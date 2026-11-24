/** Customer-facing operational notices.
 * Deliberately omit internal numbers, prices, checkout details and raw customer data.
 * No WhatsApp dispatch or external side effect occurs here.
 */
export function firstNameForWhatsapp(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.normalize('NFKC').replace(/[\r\n\t*_~`<>()[\]{}|\\]/g, ' ')
    .replace(/[^\p{L}\p{M}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const first = cleaned.split(' ')[0] ?? '';
  return first && first.length <= 32 ? first : null;
}

export function pickupCustomerMessage(customerName?: string | null): string {
  const name = firstNameForWhatsapp(customerName);
  return `${name ? `¡${name}!` : '¡Hola!'} 🍔✨ Tu pedido ya está listo para recoger. ¡Te esperamos!`;
}

export function deliveryOnTheWayMessage(customerName?: string | null): string {
  const name = firstNameForWhatsapp(customerName);
  return `${name ? `¡${name}!` : '¡Hola!'} 🛵💨 Tu pedido va en camino. ¡Muy pronto estará contigo!`;
}
