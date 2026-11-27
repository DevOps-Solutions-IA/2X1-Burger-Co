'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PiggyBank, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MetricCard } from '@/components/ui/metric-card';
import { StatStrip } from '@/components/ui/stat-strip';
import { SectionTitle } from '@/components/ui/section-title';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { formatMoney as formatCurrency } from '@/lib/money-format';
import {
  expenseBusinessDate, expenseCategories, expenseCategory, expenseCreatorKey,
  filterExpenses, getExpensePaymentState, isRetiredExpenseCategory, parseExpenseAmount, summarizeExpenses,
  type Expense, type ExpenseFilters,
} from './expense.helpers';

const blankExpenseForm = {
  concept: '',
  classification: '',
  amount: '',
  paymentMethodId: '',
  description: '',
};

type PaymentMethod = {
  id: string;
  name: string;
};

type DailySummary = {
  expenses?: {
    count?: number;
    total?: number | string;
  };
  cash?: {
    expectedAmount?: number | string;
  };
};

function getExpenseErrors(form: {
  concept: string;
  classification: string;
  amount: string;
  paymentMethodId: string;
}) {
  return {
    concept: !form.concept.trim() ? 'Ingresa un concepto.' : null,
    classification: !form.classification.trim() ? 'Ingresa una clasificación.' :
      isRetiredExpenseCategory(form.classification) ? 'Esta clasificación está retirada para nuevos gastos. Elige otra.' : null,
    amount: parseExpenseAmount(form.amount) === null ? 'Ingresa entre COP 1 y COP 9.999.999.999,99. Usa puntos para miles y coma para decimales.' : null,
    paymentMethodId: !form.paymentMethodId ? 'Selecciona un método de pago.' : null,
  };
}

export default function ExpensesPage() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<ExpenseFilters>({ search: '', period: 'all', category: '', creator: '', from: '', to: '' });
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [form, setForm] = useState(blankExpenseForm);
  const [selectedExpense, setSelectedExpense] = useState<Expense | null>(null);

  const expenses = useQuery({
    queryKey: ['expenses'],
    queryFn: () => apiFetch<Expense[]>('/expenses'),
  });
  const paymentMethods = useQuery({
    queryKey: ['payment-methods'],
    queryFn: () => apiFetch<PaymentMethod[]>('/payment-methods'),
  });
  const dailySummary = useQuery({
    queryKey: ['daily-summary'],
    queryFn: () => apiFetch<DailySummary>('/reports/daily'),
  });
  const paymentState = getExpensePaymentState(paymentMethods, form.paymentMethodId);

  const filteredExpenses = filterExpenses(expenses.data ?? [], filters);
  const summary = summarizeExpenses(filteredExpenses);
  const categories = [...new Set((expenses.data ?? []).map(expenseCategory))].sort();
  const creators = [...new Map((expenses.data ?? []).map((expense) => [
    expenseCreatorKey(expense), expense.createdBy?.fullName || 'Sin responsable disponible',
  ])).entries()];
  const parsedAmount = parseExpenseAmount(form.amount);
  const invalidRange = filters.period === 'custom' && filters.from && filters.to && filters.from > filters.to;
  const reportMoney = (value: number | string | undefined) => value == null ? 'No disponible' : formatCurrency(value);

  const rawErrors = getExpenseErrors(form);
  const formErrors = {
    concept: submitAttempted ? rawErrors.concept : null,
    classification: submitAttempted ? rawErrors.classification : null,
    amount: submitAttempted ? rawErrors.amount : null,
    paymentMethodId: paymentState.error || (submitAttempted && !paymentState.canSubmit ? 'Selecciona un método de pago disponible.' : null),
  };

  const createExpense = useMutation({
    mutationFn: () => {
      const amount = parseExpenseAmount(form.amount);
      if (amount === null) throw new Error('Revisa el monto antes de guardar.');
      if (isRetiredExpenseCategory(form.classification)) throw new Error('La clasificación está retirada para nuevos gastos.');
      if (!paymentState.canSubmit) throw new Error(paymentState.error || 'Selecciona un método de pago disponible.');
      return apiFetch('/expenses', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          amount,
        }),
      });
    },
    onSuccess: async () => {
      toast.success('Gasto registrado');
      setForm(blankExpenseForm);
      setSubmitAttempted(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['daily-report'] }),
        queryClient.invalidateQueries({ queryKey: ['daily-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['cash-current'] }),
        queryClient.invalidateQueries({ queryKey: ['current-cash'] }),
      ]);
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos registrar el gasto. Intenta de nuevo.'),
  });

  const submitExpense = () => {
    if (createExpense.isPending) return;
    setSubmitAttempted(true);

    if (rawErrors.concept || rawErrors.classification || rawErrors.amount || rawErrors.paymentMethodId || !paymentState.canSubmit) {
      toast.error('Completa concepto, clasificación, monto y método de pago antes de guardar.');
      return;
    }

    createExpense.mutate();
  };

  const resetForm = () => {
    setForm(blankExpenseForm);
    setSubmitAttempted(false);
    toast.success('Formulario listo para un nuevo gasto');
  };

  return (
    <div className="space-y-5 p-4 md:p-6 lg:p-8">
      <SectionTitle
        eyebrow="Operación diaria"
        title="Gastos"
        description="Cada peso con categoría, responsable y trazabilidad."
        status={<Badge>{dailySummary.data?.expenses?.count == null ? 'Resumen diario no disponible' : `${dailySummary.data.expenses.count} hoy`}</Badge>}
      />

      <StatStrip
        className="md:hidden"
        label="Resumen de gastos"
        items={[
          { label: 'Gastos del día', value: reportMoney(dailySummary.data?.expenses?.total), tone: 'brand' },
          { label: 'Registros de hoy', value: dailySummary.data?.expenses?.count == null ? 'No disponible' : String(dailySummary.data.expenses.count), tone: 'neutral' },
          { label: 'Caja esperada', value: reportMoney(dailySummary.data?.cash?.expectedAmount), tone: 'ink', wide: true },
        ]}
      />
      <div className="hidden gap-3 md:grid md:grid-cols-3">
        <MetricCard compact label="Gastos del día" value={reportMoney(dailySummary.data?.expenses?.total)} hint="Resumen del cierre diario" icon={<PiggyBank className="h-5 w-5" />} accent="brand" />
        <MetricCard compact label="Registros de hoy" value={dailySummary.data?.expenses?.count == null ? 'No disponible' : String(dailySummary.data.expenses.count)} hint="Egresos registrados" icon={<PiggyBank className="h-5 w-5" />} accent="ink" />
        <MetricCard compact label="Caja esperada" value={reportMoney(dailySummary.data?.cash?.expectedAmount)} hint="Según reporte operativo" icon={<PiggyBank className="h-5 w-5" />} accent="ink" />
      </div>
      {dailySummary.isError ? <p role="alert" className="text-sm text-danger">No se pudo consultar el resumen diario. El historial se consulta por separado.</p> : null}

      <div className="grid gap-5 xl:grid-cols-[0.9fr_1.1fr]">
        <Card data-testid="expense-form">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-extrabold text-ink">Registrar gasto</h2>
              <p className="mt-0.5 text-[12px] text-stone-500">Cada egreso afecta el cierre diario.</p>
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={resetForm}>Nuevo registro</Button>
          </div>

          <div className="mt-4 flex flex-wrap gap-1.5">
            {expenseCategories.map((concept) => (
              <button
                key={concept}
                type="button"
                className={`min-h-11 rounded-lg px-3 py-1.5 text-[11px] font-bold transition ${form.classification === concept ? 'bg-brand-500 text-ink' : 'bg-stone-100 text-stone-700 hover:bg-brand-50'}`}
                aria-pressed={form.classification === concept}
                onClick={() => setForm((c) => ({ ...c, concept, classification: concept }))}
                data-testid="expense-category-chip"
              >
                {concept}
              </button>
            ))}
          </div>

          <form className="mt-5 space-y-4" onSubmit={(event) => { event.preventDefault(); submitExpense(); }}>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Concepto" error={formErrors.concept} required>
                <Input data-testid="expense-concept" value={form.concept} onChange={(e) => setForm((c) => ({ ...c, concept: e.target.value }))} placeholder="Ej. Compra de carne del turno" />
              </Field>
              <Field label="Clasificación" error={formErrors.classification} hint="Elige un atajo o escribe otra clasificación vigente. Las categorías retiradas solo se conservan en el histórico." required>
                <Input list="expense-categories" data-testid="expense-classification" value={form.classification} onChange={(e) => setForm((c) => ({ ...c, classification: e.target.value }))} placeholder="Ej. Carne" />
              </Field>
            </div>
            <datalist id="expense-categories">{expenseCategories.map((category) => <option key={category} value={category} />)}</datalist>
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Monto (COP)" error={formErrors.amount} hint="Ej. 80000 o 80.000; centavos con coma: 80.000,25." required>
                <Input data-testid="expense-amount" type="text" inputMode="decimal" autoComplete="off" value={form.amount} onChange={(e) => setForm((c) => ({ ...c, amount: e.target.value }))} placeholder="80.000" />
              </Field>
              <div className="space-y-2">
                <Field label="Método de pago" error={formErrors.paymentMethodId} hint={paymentState.message} required>
                  <Select required disabled={!paymentState.canSelect} aria-busy={paymentMethods.isFetching} value={form.paymentMethodId} onChange={(e) => setForm((c) => ({ ...c, paymentMethodId: e.target.value }))} data-testid="expense-payment-method-select">
                    <option value="">{paymentState.message}</option>
                    {paymentMethods.data?.map((m) => (<option key={m.id} value={m.id}>{m.name}</option>))}
                  </Select>
                </Field>
                {paymentMethods.isFetching ? <p role="status" className="text-xs text-stone-600">{paymentMethods.isPending ? 'Cargando métodos de pago...' : 'Actualizando métodos de pago...'}</p> : null}
                {paymentState.canRetry ? <Button type="button" variant="secondary" className="whitespace-normal" disabled={paymentMethods.isFetching} onClick={() => void paymentMethods.refetch()} data-testid="expense-payment-method-retry">{paymentMethods.isFetching ? 'Reintentando...' : 'Reintentar métodos de pago'}</Button> : null}
              </div>
            </div>
            <div role="status" aria-live="polite" className="rounded-xl border border-brand-200 bg-brand-50 p-4">
              <p className="text-xs font-semibold text-stone-700">Importe que se registrará</p>
              <p className="mt-1 text-xl font-black tabular-nums text-ink" data-testid="expense-amount-preview">{parsedAmount === null ? 'Ingresa un monto válido' : formatCurrency(parsedAmount)}</p>
              <p className="mt-1 text-xs text-stone-600">Verifica el valor antes de guardar. Se envía en pesos, no en centavos.</p>
            </div>
            <Field label="Descripción" hint="Contexto operativo del egreso.">
              <Textarea value={form.description} onChange={(e) => setForm((c) => ({ ...c, description: e.target.value }))} className="min-h-[5rem]" placeholder="Proveedor, soporte o motivo del egreso" />
            </Field>
            <Button data-testid="expense-submit" type="submit" className="w-full" disabled={createExpense.isPending || !paymentState.canSubmit}>
              {createExpense.isPending ? 'Registrando...' : 'Guardar gasto'}
            </Button>
          </form>
        </Card>

        <Card className="overflow-hidden p-0" data-testid="expenses-history">
          <div className="space-y-3 border-b border-stone-100 px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-extrabold text-ink">Historial de gastos</h2>
                <p className="mt-0.5 text-[12px] text-stone-500">Datos registrados. Períodos en hora de Colombia.</p>
              </div>
              <Badge tone="neutral">{filteredExpenses.length} registros</Badge>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
              <Input aria-label="Buscar gastos" value={filters.search} onChange={(e) => setFilters((c) => ({ ...c, search: e.target.value }))} placeholder="Concepto, categoría, método o responsable" className="pl-9" data-testid="expense-history-search" />
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Período">
                <Select value={filters.period} onChange={(e) => setFilters((c) => ({ ...c, period: e.target.value as ExpenseFilters['period'] }))}>
                  <option value="all">Todo el historial</option><option value="today">Hoy</option><option value="week">Esta semana</option><option value="month">Este mes</option><option value="custom">Personalizado</option>
                </Select>
              </Field>
              <Field label="Categoría">
                <Select value={filters.category} onChange={(e) => setFilters((c) => ({ ...c, category: e.target.value }))}>
                  <option value="">Todas</option>{categories.map((category) => <option key={category} value={category}>{category}</option>)}
                </Select>
              </Field>
              <Field label="Registrado por">
                <Select value={filters.creator} onChange={(e) => setFilters((c) => ({ ...c, creator: e.target.value }))}>
                  <option value="">Todos</option>{creators.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </Select>
              </Field>
            </div>
            {filters.period === 'custom' ? <div className="grid grid-cols-2 gap-3">
              <Field label="Desde"><Input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilters((c) => ({ ...c, from: e.target.value }))} /></Field>
              <Field label="Hasta" error={invalidRange ? 'La fecha final debe ser igual o posterior a la inicial.' : null}><Input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilters((c) => ({ ...c, to: e.target.value }))} /></Field>
            </div> : null}
            <div className="rounded-xl bg-ink p-4 text-white" aria-live="polite">
              <p className="text-xs text-stone-300">Total de la selección · {filteredExpenses.length} registros</p>
              <p className="mt-1 text-2xl font-black tabular-nums">{expenses.isPending ? 'Cargando...' : expenses.isError ? 'No disponible' : formatCurrency(summary.total)}</p>
            </div>
            {summary.categories.length > 0 && !expenses.isError ? <details className="rounded-xl border border-stone-200 p-3">
              <summary className="cursor-pointer text-xs font-bold text-ink">Distribución por categoría · {summary.categories.length}</summary>
              <div className="mt-3 max-h-48 space-y-2 overflow-y-auto">{summary.categories.map((category) => <div key={category.name} className="flex justify-between gap-3 text-xs">
                <span className="min-w-0 break-words text-stone-600">{category.name} · {category.count}</span><span className="shrink-0 font-bold tabular-nums">{formatCurrency(category.total)}</span>
              </div>)}</div>
            </details> : null}
          </div>
          <div className="hide-scrollbar max-h-[30rem] overflow-y-auto divide-y divide-stone-100">
            {expenses.isLoading
              ? Array.from({ length: 5 }).map((_, i) => (<div key={i} className="px-5 py-4"><Skeleton className="h-14 rounded-xl" /></div>))
              : null}

            {expenses.isError ? <div className="space-y-3 p-5" role="alert"><p className="text-sm text-danger">No se pudo cargar el historial. No se muestran datos como si fueran cero.</p><Button variant="secondary" onClick={() => void expenses.refetch()}>Reintentar</Button></div> : null}
            {!expenses.isLoading && !expenses.isError && filteredExpenses.map((expense) => (
              <button
                key={expense.id}
                type="button"
                className="grid w-full gap-3 px-5 py-3 text-left transition hover:bg-stone-50 md:grid-cols-[0.7fr_1fr_0.5fr_0.55fr]"
                onClick={() => setSelectedExpense(expense)}
                data-testid="expense-history-item"
              >
                <div>
                  <p className="text-[12px] font-bold text-ink">{expenseBusinessDate(expense.spentAt)}</p>
                  <p className="text-[11px] text-stone-500">{expense.paymentMethod?.name || '—'}</p>
                </div>
                <div>
                  <p className="text-[12px] font-bold text-ink">{expense.concept}</p>
                  <p className="text-[11px] text-stone-500 truncate">{expense.classification || '—'}</p>
                </div>
                <p className="text-[11px] text-stone-500">{expense.createdBy?.fullName || 'Sin responsable disponible'}</p>
                <p className="text-[13px] font-extrabold text-ink tabular-nums text-right">{formatCurrency(expense.amount)}</p>
              </button>
            ))}

            {!expenses.isLoading && !expenses.isError && !filteredExpenses.length ? (
              <div className="p-8">
                <EmptyState title="Sin gastos en esta selección" description="Prueba otro período o cambia los filtros. Los registros históricos se conservan." />
              </div>
            ) : null}
          </div>
        </Card>
      </div>

      {selectedExpense ? <ExpenseDetail expense={selectedExpense} onClose={() => setSelectedExpense(null)} /> : null}
    </div>
  );
}

function ExpenseDetail({ expense: selectedExpense, onClose }: { expense: Expense; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
        <dialog ref={dialog} aria-labelledby="expense-detail-title" onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }} className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-3xl border border-stone-200 bg-white p-0 shadow-xl backdrop:bg-black/50" data-testid="expense-detail-modal">
          <div className="p-6">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h3 id="expense-detail-title" className="text-[15px] font-extrabold text-ink">Detalle del gasto</h3>
                <p className="text-[11px] text-stone-500">Fecha operativa: {expenseBusinessDate(selectedExpense.spentAt)}</p>
              </div>
              <button type="button" autoFocus aria-label="Cerrar detalle del gasto" className="min-h-11 min-w-11 rounded-lg text-stone-600 hover:bg-brand-50 hover:text-ink" onClick={onClose} data-testid="expense-detail-close">&times;</button>
            </div>
            <div className="space-y-3">
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">Concepto</p>
                <p className="mt-0.5 text-[13px] font-bold text-ink">{selectedExpense.concept}</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">Clasificación</p>
                  <p className="mt-0.5 text-[12px] font-bold text-ink">{selectedExpense.classification || '—'}</p>
                </div>
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">Método</p>
                  <p className="mt-0.5 text-[12px] font-bold text-ink">{selectedExpense.paymentMethod?.name || '—'}</p>
                </div>
              </div>
              <div className="rounded-xl border border-brand-200 bg-brand-50 p-3 text-center">
                <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">Monto</p>
                <p className="mt-0.5 text-[1.4rem] font-black text-ink tabular-nums">{formatCurrency(selectedExpense.amount)}</p>
              </div>
              {selectedExpense.description ? (
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">Descripción</p>
                  <p className="mt-1 text-[12px] text-stone-700 leading-5">{selectedExpense.description}</p>
                </div>
              ) : null}
              <dl className="space-y-2 break-words rounded-xl bg-stone-50 p-3 text-xs">
                <dt className="font-bold text-stone-600">Registrado por</dt><dd>{selectedExpense.createdBy?.fullName || 'Sin responsable disponible'}</dd>
                <dt className="font-bold text-stone-600">ID del gasto</dt><dd>{selectedExpense.id}</dd>
                <dt className="font-bold text-stone-600">Sesión de caja vinculada</dt><dd>{selectedExpense.cashSessionId || 'Sin sesión vinculada'}</dd>
                {selectedExpense.createdAt ? <><dt className="font-bold text-stone-600">Fecha de registro</dt><dd>{formatDateTime(selectedExpense.createdAt)}</dd></> : null}
              </dl>
            </div>
          </div>
        </dialog>
  );
}
