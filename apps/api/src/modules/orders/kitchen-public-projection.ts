import { OrderTicketType, type Prisma } from '@prisma/client';

export type KitchenPublicId = (scope: 'cash' | 'order' | 'round' | 'item' | 'table' | 'waiter', ...parts: string[]) => string;

const ingredients = [
  'aceite', 'aguacate', 'ajo', 'ají', 'arroz', 'azúcar', 'bacon', 'carne', 'cebolla', 'cebolla caramelizada',
  'cebolla cruda', 'cerdo', 'champiñones', 'cheddar', 'chile', 'cilantro', 'crema', 'encurtidos', 'frijoles',
  'gluten', 'guacamole', 'huevo', 'jamón', 'kétchup', 'ketchup', 'lácteos', 'leche', 'lechuga', 'limón',
  'maíz', 'maní', 'mantequilla', 'mayonesa', 'miel', 'mostaza', 'pan', 'pan brioche', 'papas', 'papitas',
  'pepinillos', 'picante', 'pimienta', 'piña', 'pollo', 'queso', 'queso cheddar', 'repollo', 'sal',
  'salsa', 'salsa bbq', 'salsa de ajo', 'salsa de tomate', 'salsa rosada', 'semillas', 'sésamo', 'soya',
  'tocineta', 'tomate', 'trigo', 'zanahoria',
].join('|');
const ingredient = `(?:${ingredients})`;
const culinaryIngredient = new RegExp(`^${ingredient}$`, 'u');
const modifierQuantity = /^(?:[1-9][0-9]?)(?:\.[0-9]{1,3})?$|^0\.[0-9]{1,3}$/;
const instruction = new RegExp(
  `^(?:(?:sin|con|extra|quitar|alergia a) ${ingredient}(?: y ${ingredient})*|` +
  `(?:agregar|añadir) (?:[1-9][0-9]? x )?${ingredient}|${ingredient} (?:aparte|extra)|` +
  'bien cocido|bien cocida|bien asado|bien asada|término medio|término tres cuartos|poco hecho|poco hecha|' +
  'pan tostado|pan sin tostar|cortar en mitades|cortar en dos|para empacar|empacar por separado)$',
  'u',
);
const review = 'Consultar indicaciones en el POS';
const dineHereAtRestaurant = 'para comer en 2x1';
const dineHereAtRestaurantDisplay = 'Para comer en 2x1';
const normalize = (value: string) => value.normalize('NFC').toLocaleLowerCase('es').trim().replace(/\s+/g, ' ');

function culinaryNote(value: string | null) {
  if (!value?.trim()) return null;
  if (value.length > 2000) return review;
  const clauses = value.split(/[\r\n,;.]+/).map(normalize).filter(Boolean);
  const isPublicInstruction = (clause: string) => clause === dineHereAtRestaurant || instruction.test(clause);
  const safe = [...new Set(clauses.filter(isPublicInstruction)
    .map(clause => clause === dineHereAtRestaurant ? dineHereAtRestaurantDisplay : clause))];
  if (clauses.some(clause => !isPublicInstruction(clause))) safe.push(review);
  return safe.join(' · ') || null;
}

function culinaryModifiers(value: Prisma.JsonValue) {
  if (!Array.isArray(value)) return value === null ? [] : [{ label: review }];
  const labels = value.slice(0, 40).map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return review;
    const label = [item.label, item.name, item.ingredient].find(entry => typeof entry === 'string');
    if (typeof label !== 'string' || label.length > 120) return review;
    const plain = normalize(label);
    const quantity = item.quantity;
    if (item.kind === 'ADD') {
      if (!culinaryIngredient.test(plain) || (quantity != null &&
          (typeof quantity !== 'number' || quantity <= 0 || !modifierQuantity.test(String(quantity))))) return review;
      return `agregar ${typeof quantity === 'number' ? `${quantity} x ` : ''}${plain}`;
    }
    const text = item.kind === 'REMOVE' && !plain.startsWith('sin ') ? `sin ${plain}` : plain;
    return instruction.test(text) || culinaryIngredient.test(text) ? text : review;
  });
  if (value.length > 40) labels.push(review);
  // Quantities or repeated instructions may be meaningful. Deduplicate only the review notice.
  return labels.filter((label, index) => label !== review || labels.indexOf(review) === index).map(label => ({ label }));
}

type PreparationTicket = {
  id: string;
  type: OrderTicketType;
  openedAt: Date;
  kitchenPendingSince?: Date | null;
  preparationBlocked?: 'KITCHEN_BASELINE_INVALID' | 'KITCHEN_SERVED_QUANTITY_PROTECTED';
  table: { label: string } | null;
  assignedWaiter: { fullName: string } | null;
  notes: string | null;
  items: { id: string; quantity: Prisma.Decimal; notes: string | null; modifiersSnapshot: Prisma.JsonValue; product: { name: string } }[];
};

// Only the configured table label and assigned staff name are approved for
// public display. Free text, contact details and internal identifiers are not.
function publicDisplayLabel(value: string | undefined, kind: 'table' | 'staff'): string | null {
  if (!value || /[\p{Cc}\p{Cf}]/u.test(value)) return null;
  const label = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  const allowed = kind === 'table'
    ? /^[\p{L}\p{M}\p{N} .#'’()_-]+$/u
    : /^[\p{L}\p{M} .'’-]+$/u;
  if (!label || label.length > 80 || !allowed.test(label) || /(?:\d[ .()-]*){7}/u.test(label)) return null;
  return label;
}

export function publicKitchenOrder(ticket: PreparationTicket, opaqueId: KitchenPublicId) {
  const id = opaqueId('order', ticket.id);
  const pendingSince = ticket.kitchenPendingSince ?? null;
  const table = publicDisplayLabel(ticket.table?.label, 'table');
  return {
    id,
    type: ticket.type,
    openedAt: ticket.openedAt,
    kitchenPendingSince: pendingSince,
    kitchenRoundId: opaqueId('round', ticket.id, (pendingSince ?? ticket.openedAt).toISOString()),
    ...(ticket.preparationBlocked ? { preparationBlocked: ticket.preparationBlocked } : {}),
    table: ticket.type === 'DINE_IN' && ticket.table ? { label: table ?? 'Mesa' } : null,
    counterLabel: ticket.type === 'COUNTER' ? 'Mostrador' : null,
    waiterLabel: ticket.type === 'DINE_IN' || ticket.type === 'TAKEAWAY'
      ? publicDisplayLabel(ticket.assignedWaiter?.fullName, 'staff')
      : null,
    notes: culinaryNote(ticket.notes),
    items: ticket.items.map(item => ({
      id: opaqueId('item', item.id),
      quantity: item.quantity,
      product: { name: item.product.name },
      notes: culinaryNote(item.notes),
      modifiersSnapshot: culinaryModifiers(item.modifiersSnapshot),
    })),
  };
}
