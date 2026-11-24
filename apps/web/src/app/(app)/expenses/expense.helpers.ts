import { parseCurrencyInput } from '@/features/pos/pos.helpers';
import { matchesSearch } from '@/lib/format';

export const expenseCategories = [
  'Nómina', 'Refrigerios', 'Activo fijo', 'Préstamos', 'PriceSmart', 'Carne',
  'Salsamentaria Cali', 'Salsamentaria Jamundí', 'Arriendo local 1', 'Arriendo local 2',
  'Transporte', 'Arriendo', 'Servicios', 'Caja menor',
];

export function isRetiredExpenseCategory(value: string) {
  const key = value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return ['mantenimiento', 'bolsas', 'servilletas', 'gas'].includes(key);
}

export function getExpensePaymentState(query: {
  data?: ReadonlyArray<{ id: string }>;
  isPending: boolean;
  isError: boolean;
}, selectedId: string) {
  if (query.isPending) return {
    canSelect: false, canSubmit: false, canRetry: false,
    error: null, message: 'Cargando métodos de pago...',
  };
  if (query.isError) return {
    canSelect: false, canSubmit: false, canRetry: true,
    error: 'No se pudieron cargar los métodos de pago. Reintenta para continuar.',
    message: 'Métodos de pago no disponibles',
  };
  if (!query.data?.length) return {
    canSelect: false, canSubmit: false, canRetry: true,
    error: 'No hay métodos de pago disponibles. Consulta al administrador o reintenta.',
    message: 'Sin métodos de pago disponibles',
  };
  return {
    canSelect: true, canSubmit: query.data.some((method) => method.id === selectedId), canRetry: false,
    error: null, message: 'Selecciona método',
  };
}

export type Expense = {
  id: string;
  concept: string;
  classification: string | null;
  description: string | null;
  amount: number | string;
  spentAt: string;
  createdAt?: string;
  cashSessionId?: string | null;
  paymentMethod: { id: string; name: string } | null;
  createdBy: { id?: string; fullName: string } | null;
};

export function parseExpenseAmount(input: string): number | null {
  const value = input.trim().replace(/^(?:COP\s*|\$\s*)/i, '');
  // Validate grouping BEFORE using the existing currency parser, which strips non-digits.
  if (!/^(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value)) return null;
  const amount = parseCurrencyInput(value);
  return Number.isFinite(amount) && amount >= 1 && amount <= 9999999999.99 ? amount : null;
}

export type ExpenseFilters = {
  search: string;
  period: 'all' | 'today' | 'week' | 'month' | 'custom';
  category: string;
  creator: string;
  from: string;
  to: string;
};

export function expenseBusinessDate(value: string | Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(value));
}

export function expenseCategory(expense: Expense) {
  return expense.classification || 'Sin clasificación';
}

export function expenseCreatorKey(expense: Expense) {
  return expense.createdBy?.id || expense.createdBy?.fullName || '__unknown';
}

export function filterExpenses(rows: Expense[], filters: ExpenseFilters, now = new Date()) {
  const today = expenseBusinessDate(now);
  let from = '';
  let to = '';
  if (filters.period === 'today') from = to = today;
  if (filters.period === 'month') { from = `${today.slice(0, 7)}-01`; to = today; }
  if (filters.period === 'week') {
    const monday = new Date(`${today}T12:00:00Z`);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    from = monday.toISOString().slice(0, 10);
    to = today;
  }
  if (filters.period === 'custom') { from = filters.from; to = filters.to; }
  return rows.filter((expense) => {
    const date = expenseBusinessDate(expense.spentAt);
    return (!from || date >= from) && (!to || date <= to) &&
      (!filters.category || expenseCategory(expense) === filters.category) &&
      (!filters.creator || expenseCreatorKey(expense) === filters.creator) &&
      matchesSearch([expense.concept, expense.classification, expense.description,
        expense.paymentMethod?.name, expense.createdBy?.fullName], filters.search);
  });
}

export function summarizeExpenses(rows: Expense[]) {
  const categories = new Map<string, { name: string; cents: number; count: number }>();
  let cents = 0;
  for (const row of rows) {
    const amount = Math.round(Number(row.amount) * 100);
    cents += amount;
    const name = expenseCategory(row);
    const category = categories.get(name) ?? { name, cents: 0, count: 0 };
    category.cents += amount;
    category.count += 1;
    categories.set(name, category);
  }
  return {
    total: cents / 100,
    categories: [...categories.values()].sort((a, b) => b.cents - a.cents)
      .map(({ name, cents: value, count }) => ({ name, total: value / 100, count })),
  };
}
