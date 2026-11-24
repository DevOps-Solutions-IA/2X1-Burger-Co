'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { MetricCard } from '@/components/ui/metric-card';
import { StatusBadge } from '@/components/sofia';
import { formatDateTime, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { SofiaConversationsInbox, SofiaInboxConversation } from '@/features/sofia/contracts';
import { ConversationDetailPanel } from './ConversationDetailPanel';
import { CONVERSATION_SCOPE_GROUPS, CONVERSATION_SIGNAL_LABEL, type ConversationSignalKey,
  type ConversationScopeKey, activeSignals, initialsFromLabel, toneFromSignal } from './format';

type FilterKey = 'all' | ConversationSignalKey;
const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'Todas' },
  { key: 'pendingReview', label: 'Por revisar' },
  { key: 'humanRequired', label: 'Atención humana' },
  { key: 'paymentSensitive', label: 'Pagos' },
  { key: 'unknownProduct', label: 'Producto no reconocido' },
  { key: 'blocked', label: 'Bloqueadas' },
  { key: 'allowlistPending', label: 'Contacto por autorizar' },
  { key: 'aiSuggestion', label: 'Sugerencias' },
];
const PAGE_SIZE = 10;
const matches = (conversation: SofiaInboxConversation, filter: FilterKey) => filter === 'all' || conversation.signals[filter];

function ConversationGroup({ groupKey, label, hint, group, filter, selectedId, onSelect }: {
  groupKey: string; label: string; hint: string;
  group: SofiaConversationsInbox['real']; filter: FilterKey;
  selectedId: string | null; onSelect: (id: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(!group.hiddenByDefault);
  const [page, setPage] = useState(0);
  const filtered = group.conversations.filter(conversation => matches(conversation, filter));
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const rows = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  return <section className="border-t border-stone-100 pt-3 first:border-0 first:pt-0" data-testid={`sofia-conversations-group-${groupKey}`}>
    <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-2 text-left focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100"
      aria-expanded={expanded} data-testid={`sofia-conversations-group-${groupKey}-toggle`}
      onClick={() => { setExpanded(!expanded); onSelect(null); }}>
      <span className="flex items-center gap-2 text-sm font-semibold text-ink">
        {expanded ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <ChevronRight aria-hidden="true" className="h-4 w-4" />}{label}
      </span>
      <span className="text-xs tabular-nums text-stone-500">{filtered.length} recibidas · {formatNumber(group.total)} total</span>
    </button>
    {expanded ? <>
      <p className="px-2 pb-3 text-xs leading-5 text-stone-500">{hint}</p>
      {!rows.length ? <p className="rounded-xl bg-stone-50 p-3 text-sm text-stone-600">Sin conversaciones recibidas para este filtro.</p> : <ul className="space-y-2">
        {rows.map(conversation => <li key={conversation.id}>
          <button type="button" aria-pressed={conversation.id === selectedId}
            data-testid={`sofia-conversations-item-${conversation.id}`} onClick={() => onSelect(conversation.id)}
            className={cn('flex w-full min-w-0 items-start gap-3 rounded-2xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100',
              conversation.id === selectedId ? 'border-brand-400 bg-brand-50' : 'border-stone-200 bg-white hover:border-brand-300')}>
            <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-xs font-bold text-brand-900">{initialsFromLabel(conversation.customerLabel)}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-2">
                <p className="break-words text-sm font-semibold text-ink">{conversation.customerLabel}</p>
                {conversation.unreadCount > 0 ? <span className="rounded-full bg-brand-500 px-2 py-1 text-xs font-bold tabular-nums text-ink" aria-label={`${conversation.unreadCount} sin leer`}>{conversation.unreadCount}</span> : null}
              </div>
              <p className="mt-1 text-xs text-stone-500">{conversation.phoneMasked ?? 'Sin identidad registrada'}</p>
              <p className="mt-2 line-clamp-2 break-words text-sm leading-5 text-stone-700">{conversation.lastMessagePreview ?? 'Sin vista previa de mensajes'}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">{activeSignals(conversation).slice(0, 2).map(signal => <StatusBadge key={signal} tone={toneFromSignal(signal)} label={CONVERSATION_SIGNAL_LABEL[signal]} withDot={false} />)}</div>
              {conversation.lastMessageAt ? <p className="mt-2 text-xs text-stone-500">{formatDateTime(conversation.lastMessageAt)}</p> : null}
            </div>
          </button>
        </li>)}
      </ul>}
      {lastPage > 0 ? <nav aria-label={`Páginas de ${label}`} className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Button type="button" size="sm" variant="secondary" disabled={currentPage === 0}
          data-testid={`sofia-conversations-group-${groupKey}-previous`} onClick={() => { setPage(currentPage - 1); onSelect(null); }}>Anterior</Button>
        <span role="status" className="text-xs tabular-nums text-stone-500">Página {currentPage + 1} de {lastPage + 1}</span>
        <Button type="button" size="sm" variant="secondary" disabled={currentPage === lastPage}
          data-testid={`sofia-conversations-group-${groupKey}-next`} onClick={() => { setPage(currentPage + 1); onSelect(null); }}>Siguiente</Button>
      </nav> : null}
    </> : null}
  </section>;
}

export function ConversationsInboxView({ inbox }: { inbox: SofiaConversationsInbox }) {
  const [selection, setSelection] = useState<{ id: string; group: ConversationScopeKey } | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const loaded = CONVERSATION_SCOPE_GROUPS.flatMap(group => inbox[group.key].conversations);
  const selected = selection ? inbox[selection.group].conversations.find(conversation =>
    conversation.id === selection.id && matches(conversation, filter)) : undefined;
  const limited = CONVERSATION_SCOPE_GROUPS.some(group => inbox[group.key].total > inbox[group.key].conversations.length);

  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="sofia-conversations-summary">
      <MetricCard compact label="Registradas" value={formatNumber(inbox.summary.totalConversations)} hint="Total informado por el servidor" />
      <MetricCard compact label="Por revisar" value={formatNumber(inbox.summary.pendingReview)} accent="warning" />
      <MetricCard compact label="Atención humana" value={formatNumber(inbox.filters.humanRequired)} accent="warning" />
      <MetricCard compact label="Consultas de pago" value={formatNumber(inbox.filters.paymentSensitive)} accent="danger" />
    </div>
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-stone-600" data-testid="sofia-conversations-secondary-summary">
      <span>Reales: {formatNumber(inbox.summary.realConversations)}</span>
      <span>Validación interna: {formatNumber(inbox.summary.internalValidationConversations)}</span>
      <span>Sandbox: {formatNumber(inbox.summary.sandboxConversations)}</span>
      <span>Históricas: {formatNumber(inbox.summary.historicalConversations)}</span>
      <span>Enviados reales registrados: {formatNumber(inbox.summary.outboundSent)}</span>
    </div>
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <Card className="min-w-0 space-y-4" data-testid="sofia-conversations-list">
        <div><h2 className="text-lg font-semibold text-ink">Bandeja de atención</h2>
          <p className="mt-1 text-xs leading-5 text-stone-500">Filtros y páginas sobre las {loaded.length} conversaciones recibidas en esta consulta.</p></div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por señal" data-testid="sofia-conversations-filters">
          {FILTERS.map(chip => <button key={chip.key} type="button" aria-pressed={filter === chip.key}
            data-testid={`sofia-conversations-filter-${chip.key}`} onClick={() => { setFilter(chip.key); setSelection(null); }}
            className={cn('min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100',
              filter === chip.key ? 'border-brand-400 bg-brand-50 text-brand-900' : 'border-stone-200 text-stone-600 hover:border-brand-300')}>
            {chip.label} <span className="tabular-nums">{loaded.filter(conversation => matches(conversation, chip.key)).length}</span>
          </button>)}
        </div>
        {limited ? <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">El servidor entrega una muestra de las conversaciones registradas. Estas páginas recorren solo los resultados recibidos, no cargan registros adicionales.</p> : null}
        {!loaded.length && inbox.summary.totalConversations === 0 ? <EmptyState title="Sin conversaciones registradas" description="Los mensajes aparecerán cuando el servidor los registre. Esta bandeja no inicia conversaciones." /> : null}
        <div className="space-y-4">{CONVERSATION_SCOPE_GROUPS.map(group => <ConversationGroup key={`${group.key}:${filter}`}
          groupKey={group.key} label={group.label} hint={group.hint} group={inbox[group.key]} filter={filter}
          selectedId={selection?.id ?? null} onSelect={id => setSelection(id ? { id, group: group.key } : null)} />)}</div>
      </Card>
      <div className="min-w-0 xl:sticky xl:top-24"><ConversationDetailPanel conversation={selected} /></div>
    </div>
  </div>;
}
