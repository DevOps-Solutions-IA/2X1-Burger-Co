'use client';

import {
  Activity,
  AlertTriangle,
  Ban,
  Bell,
  ChevronDown,
  History,
  KeyRound,
  ListChecks,
  Pause,
  Play,
  Power,
  PowerOff,
  ShieldAlert,
  ShieldCheck,
  Siren,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import {
  ControlTowerFrame,
  EmptyStrip,
  PageHeader,
  QueryStateBoundary,
  SectionHeading,
  StatCard,
  StatusBadge,
  toneFromAlertSeverity,
  toneFromCheckStatus,
  type SofiaStatusTone,
} from '@/components/sofia';
import {
  useSofiaActivateKillSwitch,
  useSofiaAlerts,
  useSofiaDeactivateKillSwitch,
  useSofiaGovernanceEvents,
  useSofiaGovernanceStatus,
  useSofiaPauseGlobal,
  useSofiaReadiness,
  useSofiaResumeGlobal,
  useSofiaRuntimeSafety,
} from '@/features/sofia/queries';
import type { SofiaGovernanceStatus, SofiaRuntimeSafety } from '@/features/sofia/contracts';
import { Button } from '@/components/ui/button';
import { formatDateTime, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { WhatsAppChannelCard } from '@/features/sofia/safety/WhatsAppChannelCard';
import { operationalStatusLabel, operationalText, readinessItemLabel } from '@/features/sofia/safety/labels';
import { useAuth } from '@/features/auth/auth-provider';

const COUNTER_META: Record<keyof SofiaRuntimeSafety['counters'], { label: string; hint: string; accent: 'brand' | 'success' | 'warning' | 'danger' | 'ink' }> = {
  messages_received_total: { label: 'Mensajes recibidos', hint: 'Total registrado', accent: 'brand' },
  messages_blocked_total: { label: 'Mensajes bloqueados', hint: 'Detenidos por protección', accent: 'warning' },
  send_attempts_total: { label: 'Intentos de envío', hint: 'Intentos registrados; no confirma envíos', accent: 'ink' },
  send_blocked_total: { label: 'Envíos bloqueados', hint: 'Detenidos antes de enviar', accent: 'danger' },
  duplicate_events_total: { label: 'Eventos duplicados', hint: 'Repeticiones detectadas', accent: 'ink' },
  payment_sensitive_total: { label: 'Consultas sobre pagos', hint: 'Requieren revisión', accent: 'warning' },
  human_escalations_total: { label: 'Atención manual', hint: 'Requieren revisión del equipo', accent: 'brand' },
  auto_reply_attempts_total: { label: 'Intentos de respuesta automática', hint: 'Total registrado', accent: 'ink' },
  auto_safe_attempts_total: { label: 'Intentos de atención automática', hint: 'Total registrado', accent: 'ink' },
  timeout_total: { label: 'Tiempos de espera agotados', hint: 'Consultas sin respuesta a tiempo', accent: 'ink' },
  allowlist_denied_total: { label: 'Contactos no autorizados', hint: 'Bloqueados por autorización', accent: 'danger' },
};

const DECLARED_FLAG_ROWS: { key: keyof SofiaRuntimeSafety['state']['declared']; label: string }[] = [
  { key: 'realSendingEnabled', label: 'Envío real de WhatsApp' },
  { key: 'autoReplyEnabled', label: 'Respuesta automática' },
  { key: 'autoSafeEnabled', label: 'Atención automática con clientes' },
  { key: 'productionEnabled', label: 'Operación con clientes' },
];

/* ------------------------------------------------------------------ */
/*  (a) Runtime safety: declarado vs. efectivo + contadores            */
/* ------------------------------------------------------------------ */

function SafetyFlagRow({ label, declared, effective, testId }: { label: string; declared: boolean; effective: boolean; testId: string }) {
  // Invariante de seguridad: mientras producción esté bloqueada, TODO lo
  // "Efectivo" debe leer false, sin importar lo declarado. Si algún día
  // effective llega en true, es una violación crítica y se marca en rojo.
  const effectiveTone: SofiaStatusTone = effective ? 'failed' : 'success';
  return (
    <tr className="border-b border-stone-100 last:border-0" data-testid={testId}>
      <td className="py-2.5 pr-3 text-[12.5px] font-semibold text-ink">{label}</td>
      <td className="py-2.5 pr-3">
        <StatusBadge tone={declared ? 'warning' : 'read_only'} label={declared ? 'Solicitado' : 'No solicitado'} />
      </td>
      <td className="py-2.5">
        <StatusBadge
          tone={effectiveTone}
          label={effective ? 'Activo: requiere revisión' : 'Desactivado'}
          data-testid={`${testId}-effective`}
        />
      </td>
    </tr>
  );
}

/**
 * Contadores operativos reales, visibles fuera del acordeón técnico — son
 * los únicos 4 de los 11 contadores que importan para una lectura rápida
 * del estado del día (el resto queda en el detalle técnico colapsado).
 */
function OperationalCountersRow({ counters }: { counters: SofiaRuntimeSafety['counters'] }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" data-testid="sofia-safety-operational-counters">
      <StatCard
        label="Mensajes recibidos"
        value={formatNumber(counters.messages_received_total)}
        icon={<Activity className="h-4 w-4" />}
        data-testid="sofia-safety-operational-counter-received"
      />
      <StatCard
        label="Mensajes bloqueados"
        value={formatNumber(counters.messages_blocked_total)}
        accent="warning"
        icon={<Ban className="h-4 w-4" />}
        data-testid="sofia-safety-operational-counter-blocked"
      />
      <StatCard
        label="Atención manual"
        value={formatNumber(counters.human_escalations_total)}
        icon={<ShieldAlert className="h-4 w-4" />}
        data-testid="sofia-safety-operational-counter-escalated"
      />
      <StatCard
        label="Consultas sobre pagos"
        value={formatNumber(counters.payment_sensitive_total)}
        accent="danger"
        icon={<KeyRound className="h-4 w-4" />}
        data-testid="sofia-safety-operational-counter-payment"
      />
    </div>
  );
}

function RuntimeSafetySection({ data }: { data: SofiaRuntimeSafety }) {
  const { state, counters } = data;
  return (
    <Card data-testid="sofia-safety-runtime-card">
      <SectionHeading
        icon={<ShieldCheck className="h-4.5 w-4.5" />}
        title="Estado de las protecciones"
        subtitle={`Consultado: ${formatDateTime(data.generatedAt)}`}
        right={
          <>
            <StatusBadge tone={state.globalPaused ? 'blocked' : 'success'} label={state.globalPaused ? 'SOFIA pausada' : 'SOFIA sin pausa'} />
            <StatusBadge tone={state.killSwitchActive ? 'blocked' : 'success'} label={state.killSwitchActive ? 'Parada de emergencia activa' : 'Sin parada de emergencia'} />
          </>
        }
      />

      <div
        className="mt-3.5 flex items-start gap-2.5 rounded-[1.1rem] border border-brand-200 bg-brand-50 px-3.5 py-3"
        role="note"
      >
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden="true" />
        <p className="text-[12px] leading-5 text-brand-800">
          Revisa la columna &ldquo;En uso&rdquo; para conocer el estado real. Una función solicitada no está
          necesariamente habilitada. Si aparece activa una función restringida, solicita una revisión inmediata.
        </p>
      </div>

      <div className="mt-3.5 overflow-x-auto rounded-[1.1rem] border border-stone-200">
        <table className="w-full text-left" data-testid="sofia-safety-flags-table">
          <thead>
            <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-semibold uppercase tracking-[0.1em] text-stone-500">
              <th className="px-3.5 py-2.5 font-semibold">Control</th>
              <th className="px-3.5 py-2.5 font-semibold">Solicitado</th>
              <th className="px-3.5 py-2.5 font-semibold">En uso</th>
            </tr>
          </thead>
          <tbody>
            {DECLARED_FLAG_ROWS.map((row) => (
              <SafetyFlagRow
                key={row.key}
                label={row.label}
                declared={state.declared[row.key]}
                effective={state.effective[row.key]}
                testId={`sofia-safety-flag-${row.key}`}
              />
            ))}
            <SafetyFlagRow
              label="SOFIA puede marcar pagos"
              declared={false}
              effective={state.effective.whatsappCanMarkPaid}
              testId="sofia-safety-flag-whatsappCanMarkPaid"
            />
          </tbody>
        </table>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <StatusBadge tone={state.automationBlocked ? 'blocked' : 'success'} label={state.automationBlocked ? 'Automatización bloqueada' : 'Automatización permitida'} />
        <StatusBadge tone="read_only" label={operationalStatusLabel(state.policy)} />
        <StatusBadge tone={state.effective.productionEnabled ? 'failed' : 'blocked'} label={state.effective.productionEnabled ? 'Operación con clientes activa: revisar' : 'Operación con clientes bloqueada'} />
      </div>

      <div className="mt-4">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-stone-600">Prioridad de los controles</p>
        <ol className="mt-2 space-y-1.5" data-testid="sofia-safety-precedence-list">
          {state.precedence.map((item, index) => (
            <li
              key={item}
              className="flex items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-1.5 text-[12px] font-semibold text-ink"
            >
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-stone-200 text-[10px] font-bold text-stone-600">
                {index + 1}
              </span>
              {operationalStatusLabel(item)}
            </li>
          ))}
        </ol>
      </div>

      <div className="mt-4">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-stone-600">Actividad registrada</p>
        <div className="mt-2 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4" data-testid="sofia-safety-counters-grid">
          {(Object.keys(COUNTER_META) as (keyof SofiaRuntimeSafety['counters'])[]).map((key) => {
            const meta = COUNTER_META[key];
            return (
              <StatCard
                key={key}
                label={meta.label}
                value={formatNumber(counters[key])}
                hint={meta.hint}
                accent={meta.accent}
                data-testid={`sofia-safety-counter-${key}`}
              />
            );
          })}
        </div>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/*  (b) Gobernanza: pausar/reanudar, kill-switch                       */
/* ------------------------------------------------------------------ */

function GovernancePanel({ status }: { status: SofiaGovernanceStatus }) {
  const { user, loading } = useAuth();
  const pauseGlobal = useSofiaPauseGlobal();
  const resumeGlobal = useSofiaResumeGlobal();
  const activateKill = useSofiaActivateKillSwitch();
  const deactivateKill = useSofiaDeactivateKillSwitch();
  const canManage = !loading && !!user?.sub && user.roles.some((role) => role === 'admin' || role === 'supervisor')
    && user.permissions.includes('settings.update');
  const actionPending = pauseGlobal.isPending || resumeGlobal.isPending || activateKill.isPending || deactivateKill.isPending;

  function handlePause() {
    if (!canManage || actionPending || status.globalPaused) return;
    if (
      window.confirm(
        '¿Pausar SOFIA? Se detienen sus sugerencias y automatizaciones. No afecta ventas, caja, inventario ni domicilios.',
      )
    ) {
      pauseGlobal.mutate(undefined);
    }
  }

  function handleResume() {
    if (!canManage || actionPending || !status.globalPaused) return;
    if (window.confirm('¿Reanudar la operación supervisada de SOFIA? Los demás bloqueos de seguridad permanecen vigentes.')) {
      resumeGlobal.mutate(undefined);
    }
  }

  function handleActivateKillSwitch() {
    if (!canManage || actionPending || status.killSwitchActive) return;
    if (
      window.confirm(
        '¿Activar la parada de emergencia? Se bloquea de inmediato toda automatización de SOFIA hasta que se desactive manualmente.',
      )
    ) {
      activateKill.mutate(undefined);
    }
  }

  function handleDeactivateKillSwitch() {
    if (!canManage || actionPending || !status.killSwitchActive) return;
    if (window.confirm('¿Desactivar la parada de emergencia? Se mantienen la pausa y los demás controles vigentes.')) {
      deactivateKill.mutate(undefined);
    }
  }

  const anyError = pauseGlobal.error ?? resumeGlobal.error ?? activateKill.error ?? deactivateKill.error;

  return (
    <Card data-testid="sofia-safety-governance-card">
      <SectionHeading
        icon={<Power className="h-4.5 w-4.5" />}
        title="Control de la operación"
        subtitle="Pausa la atención o detén las automatizaciones en una emergencia."
        tone="ink"
      />

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-[1.1rem] border border-stone-200 bg-stone-50 p-3.5" data-testid="sofia-safety-governance-pause-group">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-bold text-ink">Pausa global</p>
            <StatusBadge tone={status.globalPaused ? 'blocked' : 'success'} label={status.globalPaused ? 'Pausada' : 'Sin pausa'} />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={!canManage || status.globalPaused || actionPending}
              onClick={handlePause}
              data-testid="sofia-safety-action-pause"
            >
              <Pause className="h-4 w-4" />
              {pauseGlobal.isPending ? 'Pausando…' : 'Pausar SOFIA'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!canManage || !status.globalPaused || actionPending}
              onClick={handleResume}
              data-testid="sofia-safety-action-resume"
            >
              <Play className="h-4 w-4" />
              {resumeGlobal.isPending ? 'Reanudando…' : 'Reanudar SOFIA'}
            </Button>
          </div>
        </div>

        <div className="rounded-[1.1rem] border border-stone-200 bg-stone-50 p-3.5" data-testid="sofia-safety-governance-killswitch-group">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-bold text-ink">Parada de emergencia</p>
            <StatusBadge tone={status.killSwitchActive ? 'blocked' : 'success'} label={status.killSwitchActive ? 'Activo' : 'Inactivo'} />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={!canManage || status.killSwitchActive || actionPending}
              onClick={handleActivateKillSwitch}
              data-testid="sofia-safety-action-killswitch-activate"
            >
              <Siren className="h-4 w-4" />
              {activateKill.isPending ? 'Activando…' : 'Activar parada'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!canManage || !status.killSwitchActive || actionPending}
              onClick={handleDeactivateKillSwitch}
              data-testid="sofia-safety-action-killswitch-deactivate"
            >
              <PowerOff className="h-4 w-4" />
              {deactivateKill.isPending ? 'Desactivando…' : 'Desactivar parada'}
            </Button>
          </div>
        </div>

        <WhatsAppChannelCard />
      </div>

      {anyError ? (
        <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-semibold text-red-900" role="alert">
          No se pudo completar el cambio. Verifica el estado antes de volver a intentar.
        </p>
      ) : null}

      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <p className="text-[11.5px] text-stone-600">
          Operación: <span className="font-semibold text-ink">{operationalStatusLabel(status.phase)}</span>
        </p>
        <p className="text-[11.5px] text-stone-600">
          Renovación de credenciales: <span className="font-semibold text-ink">{operationalStatusLabel(status.secretRotationStatus)}</span>
        </p>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/*  (c) Readiness de producción                                        */
/* ------------------------------------------------------------------ */

const CHECKLIST_ACCENT: Record<'PASS' | 'WARNING' | 'BLOCKED', string> = {
  PASS: 'border-l-emerald-400',
  WARNING: 'border-l-amber-400',
  BLOCKED: 'border-l-red-400',
};

function ReadinessSection() {
  const readiness = useSofiaReadiness();
  return (
    <QueryStateBoundary
      isLoading={readiness.isLoading}
      isError={readiness.isError}
      error={readiness.error}
      data={readiness.data}
      loadingLabel="Consultando los requisitos de operación…"
      errorTitle="No se pudieron consultar los requisitos de operación"
      data-testid="sofia-safety-readiness"
    >
      {(data) => (
        <Card data-testid="sofia-safety-readiness-card">
          <SectionHeading
            icon={<ListChecks className="h-4.5 w-4.5" />}
            title="Requisitos de operación"
            subtitle={`Próxima acción: ${operationalText(data.nextRequiredAction)}`}
            right={<StatusBadge tone={toneFromCheckStatus(data.status)} label={operationalStatusLabel(data.status)} data-testid="sofia-safety-readiness-status" />}
          />

          {data.checklist.length === 0 ? (
            <EmptyStrip title="Sin controles registrados" description="No hay una revisión disponible. Esto no confirma que la operación esté habilitada." className="mt-3" />
          ) : (
            <ul className="mt-3.5 space-y-2" data-testid="sofia-safety-readiness-checklist">
              {data.checklist.map((item) => (
                <li
                  key={item.key}
                  className={cn(
                    'flex flex-col gap-1.5 rounded-xl border border-l-4 border-stone-200 bg-stone-50 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between',
                    CHECKLIST_ACCENT[item.status],
                  )}
                  data-testid={`sofia-safety-readiness-item-${item.key}`}
                >
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-semibold text-ink">{readinessItemLabel(data.checklist, item.key)}</p>
                    <p className="mt-0.5 text-[11.5px] text-stone-600">{operationalText(item.reason)}</p>
                    {item.evidence ? <p className="mt-0.5 text-[11px] text-stone-600">Registro: {operationalText(item.evidence)}</p> : null}
                  </div>
                  <StatusBadge tone={toneFromCheckStatus(item.status)} label={operationalStatusLabel(item.status)} className="shrink-0 self-start sm:self-center" />
                </li>
              ))}
            </ul>
          )}

          {(data.blockers.length > 0 || data.warnings.length > 0) && (
            <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {data.blockers.length > 0 ? (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.08em] text-red-900">
                    <AlertTriangle className="h-3.5 w-3.5" /> Pendientes que bloquean la operación
                  </p>
                  <ul className="mt-1.5 space-y-1 text-[12px] text-red-700">
                    {data.blockers.map((blocker) => (
                      <li key={blocker}>• {readinessItemLabel(data.checklist, blocker)}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {data.warnings.length > 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3">
                  <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.08em] text-amber-900">
                    <ShieldAlert className="h-3.5 w-3.5" /> Advertencias
                  </p>
                  <ul className="mt-1.5 space-y-1 text-[12px] text-amber-800">
                    {data.warnings.map((warning) => (
                      <li key={warning}>• {readinessItemLabel(data.checklist, warning)}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </Card>
      )}
    </QueryStateBoundary>
  );
}

/* ------------------------------------------------------------------ */
/*  (d) Timeline de eventos + alertas                                  */
/* ------------------------------------------------------------------ */

function GovernanceEventsSection() {
  const events = useSofiaGovernanceEvents();
  return (
    <QueryStateBoundary
      isLoading={events.isLoading}
      isError={events.isError}
      error={events.error}
      data={events.data}
      loadingLabel="Cargando historial de control…"
      errorTitle="No se pudo cargar el historial de control"
      data-testid="sofia-safety-events"
    >
      {(data) => (
        <Card className="h-full" data-testid="sofia-safety-events-card">
          <SectionHeading icon={<History className="h-4.5 w-4.5" />} title="Historial de control" tone="ink" />
          {data.length === 0 ? (
            <EmptyStrip title="Sin cambios registrados" description="No hay eventos de control para mostrar." className="mt-3" />
          ) : (
            <ol className="relative mt-3.5 space-y-0" data-testid="sofia-safety-events-list">
              {data.map((event, index) => (
                <li key={`${event.type}-${event.createdAt}-${index}`} className="relative flex gap-3 pb-4 last:pb-0">
                  {index < data.length - 1 && (
                    <span className="absolute left-[0.9375rem] top-7 h-[calc(100%-1.25rem)] w-px bg-stone-200" aria-hidden="true" />
                  )}
                  <span className="relative z-10 flex h-[1.875rem] w-[1.875rem] shrink-0 items-center justify-center rounded-full border border-stone-200 bg-stone-100 text-stone-600 shadow-sm">
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[12px] font-bold text-ink">{operationalStatusLabel(event.type)}</p>
                      <p className="text-[11px] text-stone-600">{formatDateTime(event.createdAt)}</p>
                    </div>
                    <p className="mt-0.5 text-[11.5px] font-semibold text-ink">{operationalStatusLabel(event.status)}</p>
                    <p className="mt-0.5 text-[12px] text-stone-600">{operationalText(event.detail)}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </QueryStateBoundary>
  );
}

function AlertsSection() {
  const alerts = useSofiaAlerts();
  return (
    <QueryStateBoundary
      isLoading={alerts.isLoading}
      isError={alerts.isError}
      error={alerts.error}
      data={alerts.data}
      loadingLabel="Cargando alertas…"
      errorTitle="No se pudo cargar las alertas"
      data-testid="sofia-safety-alerts"
    >
      {(data) => {
        const openCount = data.filter((alert) => alert.status === 'OPEN').length;
        return (
          <Card className="h-full" data-testid="sofia-safety-alerts-card">
            <SectionHeading
              icon={<Bell className="h-4.5 w-4.5" />}
              title="Alertas"
              tone={openCount > 0 ? 'warning' : 'ink'}
              right={<StatusBadge tone={openCount > 0 ? 'warning' : 'success'} label={`${openCount} abiertas`} />}
            />
            {data.length === 0 ? (
              <EmptyStrip title="Sin alertas abiertas" description="No hay alertas registradas para SOFIA en este momento." className="mt-3" />
            ) : (
              <ul className="mt-3.5 space-y-2.5" data-testid="sofia-safety-alerts-list">
                {data.map((alert) => (
                  <li
                    key={alert.id}
                    className={cn(
                      'rounded-xl border px-3.5 py-2.5',
                      alert.severity === 'CRITICAL'
                        ? 'border-red-200 bg-red-50'
                        : alert.severity === 'WARNING'
                          ? 'border-amber-200 bg-amber-50'
                          : 'border-stone-200 bg-stone-50',
                    )}
                    data-testid={`sofia-safety-alert-${alert.id}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[12.5px] font-bold text-ink">{alert.title}</p>
                      <div className="flex items-center gap-1.5">
                        <StatusBadge tone={toneFromAlertSeverity(alert.severity)} label={operationalStatusLabel(alert.severity)} />
                        <StatusBadge tone={alert.status === 'RESOLVED' ? 'success' : alert.status === 'ACKNOWLEDGED' ? 'pending' : 'warning'} label={operationalStatusLabel(alert.status)} />
                      </div>
                    </div>
                    <p className="mt-1 text-[12px] text-ink">{alert.message}</p>
                    <p className="mt-1 text-[11px] text-stone-600">{formatDateTime(alert.createdAt)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      }}
    </QueryStateBoundary>
  );
}

/* ------------------------------------------------------------------ */
/*  Página                                                             */
/* ------------------------------------------------------------------ */

export default function SofiaSafetyPage() {
  const runtimeSafety = useSofiaRuntimeSafety();
  const governanceStatus = useSofiaGovernanceStatus();

  return (
    <ControlTowerFrame>
      <div className="space-y-4" data-testid="sofia-safety-page">
        <PageHeader
          eyebrow="SOFIA"
          title="Seguridad"
          description="Controla la pausa, la parada de emergencia y la conexión de WhatsApp."
          statusBadges={
            governanceStatus.data ? (
              <>
                <StatusBadge tone={governanceStatus.data.globalPaused ? 'blocked' : 'success'} label={governanceStatus.data.globalPaused ? 'SOFIA pausada' : 'SOFIA sin pausa'} />
                <StatusBadge tone={governanceStatus.data.killSwitchActive ? 'blocked' : 'success'} label={governanceStatus.data.killSwitchActive ? 'Parada de emergencia activa' : 'Sin parada de emergencia'} />
                <StatusBadge tone="blocked" label="Envío real bloqueado" />
              </>
            ) : undefined
          }
          data-testid="sofia-safety-header"
        />

        <QueryStateBoundary
          isLoading={governanceStatus.isLoading}
          isError={governanceStatus.isError}
          error={governanceStatus.error}
          data={governanceStatus.data}
          loadingLabel="Consultando el estado de la operación…"
          errorTitle="No se pudo consultar el estado de la operación"
          data-testid="sofia-safety-governance"
        >
          {(data) => <GovernancePanel status={data} />}
        </QueryStateBoundary>

        <QueryStateBoundary
          isLoading={runtimeSafety.isLoading}
          isError={runtimeSafety.isError}
          error={runtimeSafety.error}
          data={runtimeSafety.data}
          loadingLabel="Consultando las protecciones…"
          errorTitle="No se pudieron consultar las protecciones"
          data-testid="sofia-safety-counters"
        >
          {(data) => <OperationalCountersRow counters={data.counters} />}
        </QueryStateBoundary>

        <details className="group" data-testid="sofia-safety-runtime-details">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-2xl border border-stone-200 bg-white px-4 py-3 text-[12.5px] font-semibold text-ink shadow-soft [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-stone-500" aria-hidden="true" />
              Protecciones y actividad registrada
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-stone-500 transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="mt-3">
            <QueryStateBoundary
              isLoading={runtimeSafety.isLoading}
              isError={runtimeSafety.isError}
              error={runtimeSafety.error}
              data={runtimeSafety.data}
              loadingLabel="Consultando las protecciones…"
              errorTitle="No se pudieron consultar las protecciones"
              data-testid="sofia-safety-runtime"
            >
              {(data) => <RuntimeSafetySection data={data} />}
            </QueryStateBoundary>
          </div>
        </details>

        <ReadinessSection />

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <GovernanceEventsSection />
          <AlertsSection />
        </div>
      </div>
    </ControlTowerFrame>
  );
}
