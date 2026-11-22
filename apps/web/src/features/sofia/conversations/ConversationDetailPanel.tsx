import { MessageCircle, ShieldCheck } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/sofia';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { SofiaInboxConversation } from '@/features/sofia/contracts';
import { CONVERSATION_SIGNAL_LABEL, MESSAGE_DIRECTION_LABEL, activeSignals, channelLabel,
  initialsFromLabel, operationalLabel, reasonLabel, recommendation, scopeLabel, toneFromSignal } from './format';

export function ConversationDetailPanel({ conversation }: { conversation: SofiaInboxConversation | undefined }) {
  if (!conversation) return <Card className="min-w-0" data-testid="sofia-conversations-detail-empty">
    <EmptyState title="Selecciona una conversación" description="Abre un grupo y elige un contacto para consultar sus mensajes y prioridades."
      icon={<MessageCircle className="h-5 w-5" />} />
  </Card>;

  const signals = activeSignals(conversation);
  return <Card className="min-w-0" data-testid="sofia-conversations-detail">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-100 pb-4">
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-sm font-bold text-brand-900">{initialsFromLabel(conversation.customerLabel)}</span>
        <div className="min-w-0"><h2 className="break-words text-lg font-semibold text-ink">{conversation.customerLabel}</h2>
          <p className="mt-1 text-sm text-stone-500">{conversation.phoneMasked ?? 'Sin identidad registrada'}</p></div>
      </div>
      <Badge tone="neutral">Solo lectura</Badge>
      <div className="flex w-full flex-wrap gap-2"><Badge>{scopeLabel(conversation.scope)}</Badge>
        <Badge tone="neutral">{channelLabel(conversation.provider, conversation.mode)}</Badge></div>
    </header>
    <dl className="mt-4 grid gap-3 rounded-2xl bg-stone-50 p-4 sm:grid-cols-2">
      {[['Conversación', operationalLabel(conversation.status)], ['Atención', operationalLabel(conversation.humanStatus)],
        ['Prioridad', reasonLabel(conversation.operationalState.replace('Monitoreo receive-only', 'Seguimiento de recepción').replace('Allowlist pendiente', 'Contacto por autorizar'))],
        ['Sofía en este contacto', conversation.sofiaEnabled ? 'Habilitada para seguimiento' : 'Deshabilitada']].map(([label, value]) => <div key={label}>
        <dt className="text-xs text-stone-500">{label}</dt><dd className="mt-1 break-words text-sm font-semibold text-ink">{value}</dd>
      </div>)}
    </dl>
    <section className="mt-4 rounded-2xl border border-brand-200 bg-brand-50 p-4" aria-label="Orientación para el equipo">
      <h3 className="text-xs font-semibold text-brand-900">Siguiente paso recomendado</h3>
      <p className="mt-2 text-sm leading-6 text-brand-900">{recommendation(conversation)}</p>
    </section>
    <section className="mt-4" aria-label="Señales de atención">
      <h3 className="text-sm font-semibold text-ink">Señales de atención</h3>
      {signals.length ? <div className="mt-2 flex flex-wrap gap-2" data-testid="sofia-conversations-detail-signals">
        {signals.map(signal => <StatusBadge key={signal} tone={toneFromSignal(signal)} label={CONVERSATION_SIGNAL_LABEL[signal]}
          data-testid={`sofia-conversations-detail-signal-${signal}`} />)}
      </div> : <p className="mt-2 text-sm text-stone-500">Sin señales activas en esta consulta.</p>}
      {conversation.operationalReasons.length ? <ul className="mt-3 space-y-2" data-testid="sofia-conversations-detail-reasons">
        {conversation.operationalReasons.map((reason, index) => <li key={`${reason.code}:${index}`}
          className="rounded-xl border border-stone-200 px-3 py-2 text-sm text-stone-700">{reasonLabel(reason.label)}</li>)}
      </ul> : null}
    </section>
    <section className="mt-5 border-t border-stone-100 pt-4" aria-label="Mensajes recibidos en la consulta">
      <h3 className="text-sm font-semibold text-ink">Mensajes disponibles · {conversation.messages.length}</h3>
      <p className="mt-1 text-xs leading-5 text-stone-500">Vistas previas sanitizadas de los mensajes incluidos por el servidor; no es el historial completo.</p>
      {!conversation.messages.length ? <div className="mt-3"><EmptyState title="Sin mensajes disponibles" description="Esta consulta no incluye mensajes para el contacto seleccionado." /></div> :
        <ol className="mt-4 max-h-[32rem] space-y-3 overflow-y-auto pr-1" tabIndex={0} aria-label="Lista de mensajes" data-testid="sofia-conversations-detail-messages">
          {conversation.messages.map(message => <li key={message.id}
            className={cn('flex', message.direction === 'OUTBOUND' ? 'justify-end' : 'justify-start')}
            data-testid={`sofia-conversations-detail-message-${message.id}`}>
            <div className={cn('min-w-0 max-w-[95%] rounded-2xl border p-3 sm:max-w-[90%]',
              message.direction === 'OUTBOUND' ? 'border-brand-200 bg-brand-50' : 'border-stone-200 bg-stone-50')}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
                <span className="font-semibold">{MESSAGE_DIRECTION_LABEL[message.direction]}</span><span>{formatDateTime(message.createdAt)}</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-ink [overflow-wrap:anywhere]">{message.bodyPreview ?? 'Sin vista previa disponible'}</p>
              <p className="mt-2 text-xs text-stone-500">{operationalLabel(message.status, 'Estado no clasificado')}
                {message.aiIntent ? ' · Análisis de Sofía registrado' : ''}
                {message.confidence !== null && Number.isFinite(message.confidence) && message.confidence >= 0 && message.confidence <= 1 ? ` · Confianza ${Math.round(message.confidence * 100)}%` : ''}
              </p>
            </div>
          </li>)}
        </ol>}
    </section>
    <p className="mt-4 flex items-start gap-2 text-xs leading-5 text-stone-500"><ShieldCheck aria-hidden="true" className="h-4 w-4 shrink-0" />Consultar no marca mensajes como leídos ni activa respuestas.</p>
  </Card>;
}
