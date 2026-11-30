import type {
  ActiveOrder, CartItem, OrderStatus, OrderType, PaymentMethod, PaymentRow, PosOrderMetadata,
  PosOrderSaveState, Product, SaleChannel,
} from './pos.types';
import { formatMoney } from '../../lib/money-format';

export const orderStatusLabels: Record<OrderStatus, string> = {
  OPEN: 'Abierta',
  IN_PREPARATION: 'En preparación',
  SERVED: 'Servida',
  PAYMENT_PENDING: 'Pago pendiente',
};

export const saleChannelLabels: Record<SaleChannel, string> = {
  MOSTRADOR: 'Mostrador',
  PARA_LLEVAR: 'Mostrador',
  MESA: 'Mesa',
  DOMICILIO: 'Domicilio',
};

export const pinnedProductCodes = [
  'HAMB-2X1',
  'CC-ORG-1500',
  'HAMBURGESA SAENCILLA',
  'CC-ORG-400',
] as const;

export const quickOrderNotes = [
  'Sin cebolla',
  'Sin papitas',
  'Sin salsa',
  'Extra queso',
  'Primero bebidas',
  'Para llevar',
] as const;

export function sanitizeCurrencyInput(value: string) {
  const [whole = '', fraction] = value.split(',');
  const digits = whole.replace(/\D/g, '');
  if (!digits) {
    return '';
  }

  const formatted = new Intl.NumberFormat('es-CO').format(Number(digits));
  return fraction === undefined ? formatted : `${formatted},${fraction.replace(/\D/g, '')}`;
}

export function parseCurrencyInput(value: string) {
  const [whole = '', fraction] = value.split(',');
  const digits = whole.replace(/\D/g, '');
  return digits ? Number(fraction === undefined ? digits : `${digits}.${fraction.replace(/\D/g, '')}`) : 0;
}

export function buildPriceInput(value: number | string) {
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 }).format(Number(value));
}

export function formatPosCurrency(value: number | string) {
  return formatMoney(value);
}

function paymentCurrencyText(value: string) {
  return value.trim().replace(/^COP\s+/i, '');
}

export function sanitizePaymentCurrencyInput(value: string) {
  // Keep invalid or incomplete text editable instead of turning it into a different amount.
  return Number.isFinite(parsePaymentAmount(value)) ? sanitizeCurrencyInput(paymentCurrencyText(value)) : value;
}

export function parsePaymentAmount(value: string) {
  const text = paymentCurrencyText(value);
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(text)) return NaN;
  const amount = parseCurrencyInput(text);
  return isPosMoneyAmount(amount) ? amount : NaN;
}

export function parseReceivedAmount(value: string) {
  if (!value.trim()) return 0;
  const amount = parsePaymentAmount(value);
  return amount > 0 ? amount : NaN;
}

export function hasInvalidPosPayments(payments: PaymentRow[], paymentMethodMap: Map<string, PaymentMethod>) {
  return !payments.length || payments.some((payment) => {
    const method = paymentMethodMap.get(payment.paymentMethodId);
    const amount = parsePaymentAmount(payment.amount);
    if (!method || !Number.isFinite(amount) || amount <= 0) return true;
    if (method.code !== 'cash') return false;

    const received = parseReceivedAmount(payment.receivedAmount);
    return Boolean(payment.receivedAmount.trim()) && (!Number.isFinite(received) || received < amount);
  });
}

export function buildOrderItemSnapshots(cart: CartItem[]) {
  return cart.map((item) => ({
    productId: item.productId,
    quantity: item.quantity,
    unitPrice: item.price,
    ...(item.notes ? { notes: item.notes } : {}),
  }));
}

export function buildCartFromOrder(order: ActiveOrder, products: Product[]): CartItem[] {
  return order.items.map((item) => {
    const product = products.find((entry) => entry.id === item.productId);
    return {
      productId: item.productId,
      name: item.product.name,
      code: item.product.code,
      categoryName: item.product.category.name,
      kind: item.product.kind,
      price: Number(item.unitPrice),
      priceInput: buildPriceInput(item.unitPrice),
      stock: Number(item.product.currentStock),
      quantity: Number(item.quantity),
      usesCustomPrice: !product || Number(item.unitPrice) !== Number(product.salePrice),
      notes: item.notes,
      persistedLine: {
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        totalPrice: Number(item.totalPrice),
      },
    };
  });
}

export function isPosCartSnapshotUnchanged(cart: CartItem[], order: ActiveOrder) {
  return cart.length === order.items.length && cart.every((item, index) => {
    const line = order.items[index];
    return line?.productId === item.productId && Number(line.quantity) === item.quantity &&
      Number(line.unitPrice) === item.price && (line.notes ?? '').trim() === (item.notes ?? '').trim();
  });
}

export function rebasePosCartSnapshots(cart: CartItem[], order: ActiveOrder): CartItem[] {
  return cart.map((item) => {
    const matches = order.items.filter((line) => line.productId === item.productId &&
      Number(line.quantity) === item.quantity && Number(line.unitPrice) === item.price &&
      (line.notes ?? '').trim() === (item.notes ?? '').trim());
    const line = matches.length === 1 ? matches[0] : undefined;
    if (!line) return item;
    return {
      ...item,
      persistedLine: { quantity: Number(line.quantity), unitPrice: Number(line.unitPrice), totalPrice: Number(line.totalPrice) },
    };
  });
}

function decimalParts(value: number): [bigint, number] {
  const [coefficient = '0', exponent = '0'] = String(value).toLowerCase().split('e');
  const [whole = '0', fraction = ''] = coefficient.split('.');
  return [BigInt(`${whole}${fraction}`), fraction.length - Number(exponent)];
}

function roundDecimalCents(coefficient: bigint, scale: number) {
  if (scale <= 2) return Number(coefficient * 10n ** BigInt(2 - scale));
  const divisor = 10n ** BigInt(scale - 2);
  const sign = coefficient < 0n ? -1n : 1n;
  return Number(sign * ((coefficient * sign + divisor / 2n) / divisor));
}

export function toPosMoneyCents(value: number) {
  if (!Number.isFinite(value)) return NaN;
  const [coefficient, scale] = decimalParts(value);
  return roundDecimalCents(coefficient, scale);
}

export function isPosMoneyAmount(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 9999999999.99) return false;
  const [coefficient, scale] = decimalParts(value);
  return scale <= 2 || coefficient % (10n ** BigInt(scale - 2)) === 0n;
}

export function getPosLineTotal(quantity: number, unitPrice: number) {
  if (!Number.isFinite(quantity) || !Number.isFinite(unitPrice)) return NaN;
  const [quantityCoefficient, quantityScale] = decimalParts(quantity);
  const [priceCoefficient, priceScale] = decimalParts(unitPrice);
  // Match Decimal multiplication and HALF_UP per line, without binary float ties.
  return roundDecimalCents(quantityCoefficient * priceCoefficient, quantityScale + priceScale) / 100;
}

export function getPosCartLineTotal(item: Pick<CartItem, 'quantity' | 'price' | 'persistedLine'>) {
  const saved = item.persistedLine;
  return saved && saved.quantity === item.quantity && saved.unitPrice === item.price
    ? saved.totalPrice : getPosLineTotal(item.quantity, item.price);
}

export function getPosProductSubtotal(cart: Pick<CartItem, 'quantity' | 'price' | 'persistedLine'>[]) {
  return cart.reduce((sum, item) => sum + toPosMoneyCents(getPosCartLineTotal(item)), 0) / 100;
}

export function getPosPaymentTotal(payments: Pick<PaymentRow, 'amount'>[]) {
  return payments.reduce((sum, payment) => sum + toPosMoneyCents(parsePaymentAmount(payment.amount)), 0) / 100;
}

export function parseDesiredTotalInput(value: string): number | null {
  if (!value.trim()) return null;
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value)) {
    throw new Error('El total debe ser mayor a cero y tener como máximo dos decimales.');
  }
  const total = parseCurrencyInput(value);
  if (!Number.isFinite(total) || total <= 0 || total > 9999999999.99) {
    throw new Error('El total está fuera del rango permitido.');
  }
  return total;
}

export function getPersistedDesiredTotal(order: ActiveOrder) {
  return Number(order.manualCharge ?? 0) !== 0 || Number(order.discount ?? 0) !== 0
    ? Number(order.subtotal)
    : null;
}

export function getPosFinancialSummary(
  productSubtotal: number,
  deliveryFee: number,
  desiredTotal: number | null,
  persistedAdjustment?: Pick<ActiveOrder, 'manualCharge' | 'discount'>,
) {
  const baseCents = toPosMoneyCents(productSubtotal) + toPosMoneyCents(deliveryFee);
  if (persistedAdjustment) {
    const manualCharge = Number(persistedAdjustment.manualCharge);
    const discount = Number(persistedAdjustment.discount);
    return {
      productSubtotal, manualCharge, discount, deliveryFee,
      total: (baseCents + toPosMoneyCents(manualCharge) - toPosMoneyCents(discount)) / 100,
    };
  }
  const totalCents = desiredTotal === null ? baseCents : toPosMoneyCents(desiredTotal);
  return {
    productSubtotal,
    manualCharge: Math.max(totalCents - baseCents, 0) / 100,
    discount: Math.max(baseCents - totalCents, 0) / 100,
    deliveryFee,
    total: totalCents / 100,
  };
}

export function getPosOrderFinancialIssue(order: ActiveOrder) {
  const amounts = [Number(order.subtotal), Number(order.manualCharge), Number(order.discount),
    order.type === 'DELIVERY' ? Number(order.deliveryFee) : 0, ...order.items.map((item) => Number(item.totalPrice))];
  if (amounts.every(isPosMoneyAmount)) {
    const productsCents = order.items.reduce((sum, item) => sum + toPosMoneyCents(Number(item.totalPrice)), 0);
    const feeCents = order.type === 'DELIVERY' ? toPosMoneyCents(Number(order.deliveryFee)) : 0;
    const expected = productsCents + feeCents + toPosMoneyCents(Number(order.manualCharge)) - toPosMoneyCents(Number(order.discount));
    if (expected === toPosMoneyCents(Number(order.subtotal))) return null;
  }
  return 'La cuenta guardada requiere revisión: su total no coincide con las líneas, el domicilio y los ajustes persistidos. Revisa la cuenta antes de aplicar un ajuste explícito.';
}

function requestErrorStatus(error: unknown) {
  return typeof error === 'object' && error !== null && 'status' in error &&
    typeof error.status === 'number' && Number.isInteger(error.status) ? error.status : 0;
}

export async function persistPosOrderDraft({
  state, cart, metadata, desiredTotal, request, onPersisted,
}: {
  state: PosOrderSaveState;
  cart: CartItem[];
  metadata: PosOrderMetadata;
  desiredTotal?: number | null;
  request: <T>(path: string, init: RequestInit) => Promise<T>;
  onPersisted?: (order: ActiveOrder) => void;
}): Promise<ActiveOrder> {
  if (state.busy) throw new Error('Hay una operación en curso. Espera antes de reintentar.');
  if (state.reloadRequired) throw new Error('La comanda cambió. Recarga la comanda antes de volver a guardar.');
  if (state.creationUncertain) throw new Error('Resultado de apertura incierto. Verifica las comandas abiertas antes de abrir otro pedido.');
  if (desiredTotal != null && (!isPosMoneyAmount(desiredTotal) || desiredTotal <= 0)) {
    throw new Error('El total debe ser válido y tener como máximo dos decimales.');
  }

  const items = buildOrderItemSnapshots(cart);
  const fingerprint = JSON.stringify({ metadata, items, desiredTotal });
  const remember = (order: ActiveOrder) => {
    state.order = order;
    onPersisted?.(order);
    if (!Number.isSafeInteger(order.revision) || order.revision < 0) {
      throw new Error('No pudimos validar la revisión guardada. Recarga la comanda.');
    }
    return order;
  };
  const putPending = async () => {
    try {
      const saved = remember(await request<ActiveOrder>(`/orders/${state.order!.id}/items`, {
        method: 'PUT', body: JSON.stringify(state.pendingItems!.payload),
      }));
      state.pendingItems = null;
      return saved;
    } catch (error) {
      const status = requestErrorStatus(error);
      if (status >= 400 && status < 500 && status !== 408) state.pendingItems = null;
      throw error;
    }
  };

  state.busy = true;
  try {
    // Replay an uncertain PUT before PATCH can advance its revision or identity.
    if (state.pendingItems) {
      const sameDraft = state.pendingItems.fingerprint === fingerprint;
      const replayed = await putPending();
      if (sameDraft) return replayed;
    }
    if (state.order) {
      if (!Number.isSafeInteger(state.order.revision)) {
        throw new Error('Recarga la comanda para obtener su revisión.');
      }
      remember(await request<ActiveOrder>(`/orders/${state.order.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ...metadata, expectedRevision: state.order.revision }),
      }));
    } else {
      const createMetadata = { ...metadata };
      delete createMetadata.status;
      state.creationUncertain = true;
      try {
        const created = await request<ActiveOrder>('/orders', {
          method: 'POST', body: JSON.stringify({ ...createMetadata, items }),
        });
        state.creationUncertain = false;
        remember(created);
      } catch (error) {
        const status = requestErrorStatus(error);
        if (status >= 400 && status < 500 && status !== 408) state.creationUncertain = false;
        if (state.creationUncertain) {
          throw new Error('Resultado de apertura incierto. Verifica las comandas abiertas antes de abrir otro pedido.');
        }
        throw error;
      }
      if (desiredTotal === undefined) return state.order!;
    }
    state.pendingItems = {
      fingerprint,
      payload: {
        items,
        expectedRevision: state.order!.revision,
        ...(desiredTotal === undefined ? {} : {
          desiredTotal,
          adjustmentRequestId: crypto.randomUUID(),
        }),
      },
    };
    return await putPending();
  } catch (error) {
    if (requestErrorStatus(error) === 409) {
      state.reloadRequired = true;
      state.pendingItems = null;
    }
    throw error;
  } finally {
    state.busy = false;
  }
}

export function toggleNoteSnippet(currentNotes: string, snippet: string) {
  const lines = currentNotes
    .split(/[\n,]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const alreadyIncluded = lines.includes(snippet);
  const nextLines = alreadyIncluded
    ? lines.filter((line) => line !== snippet)
    : [...lines, snippet];

  return nextLines.join(', ');
}

export function createPaymentRow(paymentMethodId = '', amount = '0', receivedAmount = ''): PaymentRow {
  return {
    paymentMethodId,
    amount,
    receivedAmount,
  };
}

export function getOrderTypeVisual(type: OrderType) {
  switch (type) {
    case 'DINE_IN':
      return {
        pillClass:
          'inline-flex items-center rounded-full border border-orange-200 bg-orange-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.06em] text-orange-700',
        label: 'Mesa',
      };
    case 'DELIVERY':
      return {
        pillClass:
          'inline-flex items-center rounded-full border border-purple-200 bg-purple-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.06em] text-purple-700',
        label: 'Domicilio',
      };
    case 'TAKEAWAY':
      return {
        pillClass:
          'inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.06em] text-emerald-700',
        label: 'Para llevar',
      };
    case 'COUNTER':
    default:
      return {
        pillClass:
          'inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.06em] text-slate-600',
        label: 'Directa',
      };
  }
}
