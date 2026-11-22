import {
  firstNameForWhatsapp, pickupCustomerMessage, deliveryOnTheWayMessage,
} from './customer-notification.copy';

describe('WhatsApp operational messages: clean, personalized and safe', () => {
  it.each([
    ['Carlos Andrés', 'Carlos'], ['María Fernanda', 'María'],
    ['Ana-María', 'Ana-María'], ['JOSÉ', 'JOSÉ'],
  ])('uses only first name for %s', (input, expected) => {
    expect(firstNameForWhatsapp(input)).toBe(expected);
  });

  it('pickup is short and only promises collection when ready', () => {
    expect(pickupCustomerMessage('Carlos Pérez'))
      .toBe('¡Carlos! 🍔✨ Tu pedido ya está listo para recoger. ¡Te esperamos!');
  });

  it('dispatch says en camino only when true dispatch happened', () => {
    expect(deliveryOnTheWayMessage('Carlos Pérez'))
      .toBe('¡Carlos! 🛵💨 Tu pedido va en camino. ¡Muy pronto estará contigo!');
  });

  it('does not include internal order IDs, prices, markup or extra paragraphs', () => {
    const body = pickupCustomerMessage('Carlos *secret*\n CMD-909');
    expect(body).toBe('¡Carlos! 🍔✨ Tu pedido ya está listo para recoger. ¡Te esperamos!');
    expect(body).not.toMatch(/CMD-|\$|\n|\*/);
  });

  it('safe fallback when customer name is missing or malformed', () => {
    expect(pickupCustomerMessage()).toMatch(/^¡Hola! 🍔✨/);
    expect(deliveryOnTheWayMessage('\n* <>')).toMatch(/^¡Hola! 🛵💨/);
    expect(firstNameForWhatsapp('A'.repeat(55))).toBeNull();
  });
});
