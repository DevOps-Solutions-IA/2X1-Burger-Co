import type { PaymentMethod } from './pos.types';

const presentation = new Map([
  ['cash', { priority: 0, label: 'Efectivo' }],
  ['nequi', { priority: 1, label: 'Nequi' }],
  ['bold', { priority: 2, label: 'Bold' }],
  ['transfer', { priority: 3, label: 'Transferencia (otros bancos)' }],
]);

export function presentPaymentMethods(methods: readonly PaymentMethod[]) {
  // Exact catalog codes only: generic cards are not evidence of a Bold payment.
  return methods
    .map(method => ({ ...method, label: presentation.get(method.code)?.label ?? method.name }))
    .sort((a, b) =>
      (presentation.get(a.code)?.priority ?? presentation.size)
      - (presentation.get(b.code)?.priority ?? presentation.size),
    );
}
