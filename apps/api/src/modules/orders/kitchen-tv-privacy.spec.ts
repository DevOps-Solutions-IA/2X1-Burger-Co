import { kitchenTvModifiers, kitchenTvNote } from './kitchen-tv-privacy';

it('retains the canonical checkout ingredient/kind/quantity instructions, not only presentation labels', () => {
  expect(kitchenTvModifiers([
    { kind: 'REMOVE', ingredient: 'cebolla', quantity: null },
    { kind: 'ADD', ingredient: 'queso', quantity: 2 },
    { kind: 'NOTE', ingredient: 'Salsa aparte' },
  ])).toEqual([{ label: 'Sin cebolla' }, { label: 'Agregar 2 x queso' }, { label: 'Salsa aparte' }]);
});

it('redacts case variants of known customers, fixed-line contacts and explicit money only in the TV projection', () => {
  const original = 'CLIENTE PRIVADO, llamar (601) 765 4321, cobrar $ 35.000 COP.\n2 hamburguesas sin cebolla';
  const result = kitchenTvNote(original, 'Cliente Privado');
  expect(result).not.toMatch(/CLIENTE PRIVADO|765 4321|35\.000/i);
  expect(result).toContain('2 hamburguesas sin cebolla');
  expect(original).toContain('35.000');
});
