import { OrderTicketType, type Prisma } from '@prisma/client';

export type KitchenPublicId = (scope: 'cash' | 'order' | 'round' | 'item' | 'table' | 'waiter', ...parts: string[]) => string;

const ingredients = [
  'aceite', 'aguacate', 'ajo', 'ají', 'arroz', 'azúcar', 'bacon', 'carne', 'cebolla', 'cebolla caramelizada',
  'cebolla cruda', 'cerdo', 'champiñones', 'cheddar', 'chile', 'cilantro', 'crema', 'encurtidos', 'frijoles',
  'gluten', 'guacamole', 'huevo', 'jamón', 'kétchup', 'ketchup', 'lácteos', 'leche', 'lechuga', 'limón',
  'maíz', 'maní', 'mantequilla', 'mayonesa', 'miel', 'mostaza', 'pan', 'pan brioche', 'papas', 'papitas',
  'pepinillos', 'picante', 'pimienta', 'piña', 'pollo', 'queso', 'queso cheddar', 'repollo', 'sal',
  'salsa', 'salsas', 'salsa bbq', 'salsa de ajo', 'salsa de tomate', 'salsa rosada', 'salsa tártara',
  'tártara', 'tartara', 'semillas', 'sésamo', 'soya',
  'tocineta', 'tomate', 'trigo', 'vegetales', 'verduras', 'zanahoria',
].join('|');
const ingredient = `(?:${ingredients})`;
const culinaryIngredient = new RegExp(`^${ingredient}$`, 'u');
const modifierQuantity = /^(?:[1-9][0-9]?)(?:\.[0-9]{1,3})?$|^0\.[0-9]{1,3}$/;
const instruction = new RegExp(
  `^(?:(?:sin|con|extra|quitar|alergia a) ${ingredient}(?:(?: y | ni | e )${ingredient})*|` +
  `(?:agregar|añadir) (?:[1-9][0-9]? x )?${ingredient}|${ingredient} (?:aparte|extra)|` +
  'bien cocido|bien cocida|bien asado|bien asada|término medio|término tres cuartos|poco hecho|poco hecha|' +
  'primero bebidas|entrega rápida|bien asada|pan tostado|pan sin tostar|cortar en mitades|cortar en dos|cortar por la mitad|cortad[oa] en (?:dos|mitades)|' +
  'para llevar|para empacar|empacar (?:todo )?(?:junto|por separado)|todo (?:junto|por separado))$',
  'u',
);
const review = 'Consultar indicaciones en el POS';
const dineHereAtRestaurant = /^(?:para )?comer (?:aquí|aqui|en (?:el local|2\s*[x×]\s*1))$/u;
const dineHereAtRestaurantDisplay = 'Para comer en 2x1';
const normalize = (value: string) => value.normalize('NFC').toLocaleLowerCase('es').trim().replace(/\s+/g, ' ');

function publicInstruction(clause: string): string | null {
  const text = clause.replace(/^(?:por favor )|(?: por favor)$/gu, '');
  if (dineHereAtRestaurant.test(text)) {
    return /2\s*[x×]\s*1$/u.test(text) ? dineHereAtRestaurantDisplay : 'Para comer aquí';
  }
  return instruction.test(text) ? text : null;
}

// Old POS and Waiter clients concatenate instruction chips with spaces. Match a
// full sequence of allowed instructions; never extract a substring from raw text.
function parseInstructionSequence(clause: string): string[] | null {
  if (clause.length > 280) return null;
  const words = clause.split(' ');
  if (words.length > 36) return null;
  const suffix: Array<string[] | undefined> = [];
  suffix[words.length] = [];
  for (let start = words.length - 1; start >= 0; start--) {
    for (let end = words.length; end > start; end--) {
      const rest = suffix[end];
      if (!rest) continue;
      const current = publicInstruction(words.slice(start, end).join(' '));
      if (current) {
        suffix[start] = [current, ...rest];
        break;
      }
      if (start > 0 && ['y', 'e'].includes(words[start] ?? '') && end === start + 1 && rest.length) {
        suffix[start] = rest;
        break;
      }
    }
  }
  return suffix[0] ?? null;
}

function culinaryNote(value: string | null) {
  if (!value?.trim()) return null;
  if (value.length > 2000) return review;
  const clauses = value.split(/[\r\n,;.·¡!¿?]+/u).map(normalize).filter(Boolean);
  const safe = new Set<string>();
  let needsReview = false;
  for (const clause of clauses) {
    const parsed = parseInstructionSequence(clause);
    if (!parsed) needsReview = true;
    else for (const label of parsed) safe.add(label);
  }
  if (needsReview) safe.add(review);
  return [...safe].join(' · ') || null;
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
    return (parseInstructionSequence(text)?.join(' · ') ?? (culinaryIngredient.test(text) ? text : review));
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

function publicCounterCustomerLabel(type: OrderTicketType, value: string | null | undefined, includeDelivery = false): string | null {
  if (type !== OrderTicketType.COUNTER && type !== OrderTicketType.TAKEAWAY && !(includeDelivery && type === OrderTicketType.DELIVERY)) return null;
  if (!value || /[\p{Cc}\p{Cf}]/u.test(value)) return null;
  const label = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  // Do not treat a phone number, email or URL as a name.
  return label.length <= 120 && /^[\p{L}][\p{L}\p{M} '’-]*$/u.test(label) ? (type === OrderTicketType.DELIVERY ? (label.split(' ')[0] ?? null) : label) : null;
}

export function publicKitchenOrder(ticket: PreparationTicket, opaqueId: KitchenPublicId, counterCustomerName?: string | null, includeDelivery = false) {
  const id = opaqueId('order', ticket.id);
  const pendingSince = ticket.kitchenPendingSince ?? null;
  const table = publicDisplayLabel(ticket.table?.label, 'table');
  const counterCustomerLabel = publicCounterCustomerLabel(ticket.type, counterCustomerName, includeDelivery);
  return {
    id,
    type: ticket.type,
    openedAt: ticket.openedAt,
    kitchenPendingSince: pendingSince,
    kitchenRoundId: opaqueId('round', ticket.id, (pendingSince ?? ticket.openedAt).toISOString()),
    ...(ticket.preparationBlocked ? { preparationBlocked: ticket.preparationBlocked } : {}),
    table: ticket.type === 'DINE_IN' && ticket.table ? { label: table ?? 'Mesa' } : null,
    counterLabel: ticket.type === 'COUNTER' ? 'Mostrador' : null,
    ...(counterCustomerLabel ? { counterCustomerLabel } : {}),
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
