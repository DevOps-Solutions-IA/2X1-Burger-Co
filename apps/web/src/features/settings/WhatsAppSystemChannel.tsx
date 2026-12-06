'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Image from 'next/image';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/features/auth/auth-provider';
import { getStoredAccessToken, resolveApiUrl } from '@/lib/api';
import {
  canReadWhatsAppChannel, canWriteWhatsAppChannel, channelQrImage, readWhatsAppChannelResponse,
  whatsappChannelPolicyPatchSchema, whatsappChannelPolicySchema, whatsappChannelScope,
  whatsappChannelStatusSchema, type WhatsAppChannelPolicy, type WhatsAppChannelStatus,
} from './whatsapp-channel-contracts';

const base = '/settings/whatsapp/channel';
type SessionAction = 'connect' | 'disconnect' | 'logout';
const actionLabels: Record<SessionAction, string> = {
  connect: 'Conectar con QR', disconnect: 'Desconectar canal', logout: 'Cerrar sesión',
};
const statusLabels: Record<WhatsAppChannelStatus['status'], string> = {
  DISABLED: 'No disponible', DISCONNECTED: 'Desconectado', CONNECTING: 'Conectando', WAITING_QR: 'Preparando QR',
  QR_READY: 'QR disponible', CONNECTED: 'Conectado', RECONNECTING: 'Reconectando', FAILED: 'Requiere revisión',
  LOGGED_OUT: 'Sesión cerrada', DISCOVERY_CAPTURED: 'Vinculación pendiente de revisión',
};

async function channelRequest<T extends z.ZodType>(path: string, schema: T, init: RequestInit = {}) {
  const token = getStoredAccessToken();
  if (!token) throw new Error('Sesion no disponible.');
  // The canonical QR bootstrap may wait up to 15 seconds for a real code.
  const timeout = AbortSignal.timeout(path === '/connect' ? 25_000 : 10_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetch(`${resolveApiUrl()}${base}${path}`, {
    ...init, signal, credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  });
  return readWhatsAppChannelResponse(response, schema);
}

export function WhatsAppSystemChannel() {
  const { user, loading } = useAuth();
  if (loading || !user || !canReadWhatsAppChannel(user)) return null;
  const scope = whatsappChannelScope(user);
  return <ChannelControls key={scope} scope={scope} />;
}

function ChannelControls({ scope }: { scope: string }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const canRead = canReadWhatsAppChannel(user) && !!user && whatsappChannelScope(user) === scope;
  const canWrite = canRead && canWriteWhatsAppChannel(user);
  const access = useRef({ canRead, canWrite });
  access.current = { canRead, canWrite };
  const lifetime = useRef<AbortController | null>(null);
  const sessionLock = useRef(false);
  const submissionLock = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); lifetime.current = null; };
  }, []);
  const statusKey = ['settings', 'whatsapp-channel', scope, 'status'] as const;
  const policyKey = ['settings', 'whatsapp-channel', scope, 'policy'] as const;
  const statusQuery = useQuery({
    queryKey: statusKey, enabled: canRead, retry: false, gcTime: 0, staleTime: 0,
    queryFn: async ({ signal }) => {
      if (sessionLock.current) throw new Error('Sesion en proceso de cambio.');
      const data = await channelRequest('/status', whatsappChannelStatusSchema, { signal });
      if (sessionLock.current) throw new Error('Sesion en proceso de cambio.');
      return data;
    },
    refetchInterval: query => query.state.error || sessionLock.current ? false :
      ['DISCONNECTED', 'CONNECTING', 'WAITING_QR', 'QR_READY', 'RECONNECTING'].includes(query.state.data?.status ?? '') ? 4_000 : 10_000,
    refetchIntervalInBackground: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const policyQuery = useQuery({
    queryKey: policyKey, enabled: canRead, retry: false, gcTime: 0, staleTime: 0,
    queryFn: ({ signal }) => channelRequest('/policy', whatsappChannelPolicySchema, { signal }),
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const [draft, setDraft] = useState<WhatsAppChannelPolicy | null>(null);
  const [needsReload, setNeedsReload] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState(false);
  const [action, setAction] = useState<SessionAction | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const dialogId = useId();
  const current = draft ?? policyQuery.data;
  const save = useMutation({
    retry: false, gcTime: 0,
    mutationFn: async (value: WhatsAppChannelPolicy) => {
      if (!access.current.canWrite || !lifetime.current || needsReload) throw new Error('Operacion no disponible.');
      const patch = whatsappChannelPolicyPatchSchema.parse({ expectedRevision: value.revision, enabled: value.enabled, paused: value.paused });
      return channelRequest('/policy', whatsappChannelPolicySchema, {
        method: 'PATCH', body: JSON.stringify(patch), signal: lifetime.current.signal,
      });
    },
    onSuccess: data => {
      if (!lifetime.current || !access.current.canWrite) return;
      client.setQueryData(policyKey, data); setDraft(null); setNeedsReload(false); setSaveError(null);
      void client.invalidateQueries({ queryKey: statusKey, exact: true });
      void client.invalidateQueries({ queryKey: ['settings', 'whatsapp-control-plane'] });
      void client.invalidateQueries({ queryKey: ['settings', 'whatsapp-closing-group'] });
      setNotice('Configuración guardada.');
    },
    onError: (error: unknown) => {
      if (!lifetime.current) return;
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      setNeedsReload(true);
      setSaveError(status === 409
        ? 'La configuracion cambio en otra sesion. Conservamos tu borrador; recarga y revisa antes de guardar.'
        : 'No pudimos confirmar el guardado. Conservamos tu borrador; recarga antes de reintentar.');
    },
    onSettled: () => { submissionLock.current = false; },
  });
  const session = useMutation({
    retry: false, gcTime: 0,
    mutationFn: async (command: SessionAction) => {
      if (!access.current.canWrite || !confirmed || action !== command || !dialog.current?.open || !lifetime.current || sessionLock.current) throw new Error('Confirmacion requerida.');
      sessionLock.current = true;
      await client.cancelQueries({ queryKey: statusKey, exact: true });
      if (!access.current.canWrite || !lifetime.current) throw new Error('Operacion no disponible.');
      return channelRequest(`/${command}`, whatsappChannelStatusSchema, { method: 'POST', signal: lifetime.current.signal });
    },
    onSuccess: data => {
      if (!lifetime.current || !access.current.canWrite) return;
      client.setQueryData(statusKey, data); setSessionError(false); closeDialog();
      void client.invalidateQueries({ queryKey: ['settings', 'whatsapp-control-plane'] });
      void client.invalidateQueries({ queryKey: ['settings', 'whatsapp-closing-group'] });
    },
    onError: () => {
      if (!lifetime.current) return;
      setSessionError(true); closeDialog();
    },
    onSettled: () => { sessionLock.current = false; submissionLock.current = false; },
  });
  function closeDialog() {
    setAction(null); setConfirmed(false); dialog.current?.close(); trigger.current?.focus();
  }
  useEffect(() => {
    if (action && canWrite && !dialog.current?.open) dialog.current?.showModal();
    if (!canWrite) { dialog.current?.close(); setAction(null); setConfirmed(false); }
  }, [action, canWrite]);

  const busy = save.isPending || session.isPending;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const status = !statusQuery.isError && !sessionError && !session.isPending &&
    now - statusQuery.dataUpdatedAt < 12_000 ? statusQuery.data : undefined;
  const channelAllowed = policyQuery.data?.enabled === true && policyQuery.data.paused === false;
  const qr = channelAllowed && !policyQuery.isError && status ? channelQrImage(status, now) : null;

  async function reloadPolicy() {
    const result = await policyQuery.refetch();
    if (!lifetime.current || !access.current.canRead) return;
    if (result.isError || !result.data) { setSaveError('No se pudo recargar. Conservamos tu borrador.'); return; }
    // Explicit reload rebases only the revision; never silently discards the operator's choices.
    setDraft(previous => previous ? { ...previous, revision: result.data.revision } : null);
    setNeedsReload(false); setSaveError(null);
    setNotice('Configuracion recargada. Revisa tu borrador antes de guardar.');
  }

  if (!canRead) return null;
  return <Card className="space-y-5" data-testid="settings-whatsapp-system-channel">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-200 pb-4">
      <div><h3 className="text-base font-extrabold text-ink">Canal global de WhatsApp</h3>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-stone-600">{status?.connected ? 'Cuenta vinculada. Consulta los usos disponibles abajo.' : status?.status === 'QR_READY' ? 'Escanea el QR para vincular la cuenta.' : status?.status === 'CONNECTING' || status?.status === 'RECONNECTING' || status?.status === 'WAITING_QR' ? 'Estableciendo conexión con WhatsApp…' : policyQuery.isError || !policyQuery.data ? 'Verificando configuración del canal…' : !policyQuery.data.enabled ? 'Habilita el canal para conectar WhatsApp.' : policyQuery.data.paused ? 'Reanuda el canal para recuperar la conexión.' : 'Conecta la cuenta de WhatsApp que utilizará el sistema.'}</p></div>
      <Badge tone={status?.status === 'CONNECTED' ? 'success' : 'neutral'}>{status ? statusLabels[status.status] : 'Sin estado verificado'}</Badge>
    </header>
    {statusQuery.isPending ? <p role="status" className="text-sm text-stone-600">Consultando canal...</p> : null}
    {statusQuery.isError || sessionError ? <p role="alert" className="text-sm text-red-800">No se pudo verificar el canal. Actualiza el estado antes de continuar; no repitas acciones sin verificar.</p> : null}
    {qr ? <section aria-label="Vinculacion privada del canal" className="flex flex-col items-center gap-3 rounded-xl border border-stone-200 bg-stone-50 p-4 sm:flex-row">
      <Image src={qr} alt="QR privado para vincular WhatsApp del sistema" width={240} height={240} unoptimized className="h-auto w-60 max-w-full rounded-lg bg-white p-2" />
      <p className="max-w-sm text-sm leading-6 text-stone-600">Escanea desde el telefono autorizado, en Dispositivos vinculados. No compartas ni captures este QR.</p>
    </section> : null}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" disabled={busy || statusQuery.isFetching} onClick={async () => {
        const result = await statusQuery.refetch();
        if (lifetime.current && !result.isError) setSessionError(false);
      }}>Actualizar estado</Button>
      {canWrite ? ((status?.connected ? ['disconnect', 'logout'] : status?.status === 'QR_READY' || status?.status === 'CONNECTING' || status?.status === 'WAITING_QR' || status?.status === 'RECONNECTING' ? ['disconnect'] : ['connect', 'logout']) as SessionAction[]).map(command => <Button key={command} type="button"
        variant={command === 'connect' ? 'default' : 'secondary'} disabled={busy || !status || (command === 'connect' &&
          (!channelAllowed || policyQuery.isError || status.status === 'DISABLED' || status.connected)) || (command === 'logout' && status.status === 'LOGGED_OUT')}
        aria-haspopup="dialog" aria-controls={dialogId} onClick={event => {
          trigger.current = event.currentTarget; setConfirmed(false); setAction(command);
        }}>{actionLabels[command]}</Button>) : null}
    </div>
    <form className="space-y-4 border-t border-stone-200 pt-4" onSubmit={event => {
      event.preventDefault();
      if (canWrite && draft && !busy && !submissionLock.current && !needsReload && !policyQuery.isError && !policyQuery.isFetching) {
        submissionLock.current = true;
        setNotice(null); setSaveError(null); save.mutate(draft);
      }
    }}>
      <h4 className="text-sm font-bold text-ink">Configuración del canal</h4>
      {policyQuery.isPending ? <p role="status" className="text-sm text-stone-600">Consultando configuracion...</p> : null}
      {policyQuery.isError ? <p role="alert" className="text-sm text-red-800">No se pudo verificar la configuracion. Conservamos tu borrador si existe.</p> : null}
      {current ? <div className="grid gap-3 sm:grid-cols-2">
        {(['enabled', 'paused'] as const).map(field => <label key={field} className="flex min-h-11 items-center gap-3 rounded-xl border border-stone-200 p-3 text-sm font-semibold text-ink">
          <input type="checkbox" className="h-5 w-5 accent-brand-500" checked={current[field]} disabled={!canWrite || busy || policyQuery.isFetching}
            onChange={event => { setNotice(null); setDraft({ ...current, [field]: event.target.checked }); }} />
          {field === 'enabled' ? 'Canal habilitado' : 'Canal pausado'}
        </label>)}
      </div> : null}
      {saveError ? <p role="alert" className="text-sm text-red-800">{saveError}</p> : null}
      {notice ? <p role="status" className="text-sm text-stone-700">{notice}</p> : null}
      <div className="flex flex-wrap gap-2">
        {canWrite ? <Button type="submit" disabled={!draft || busy || needsReload || policyQuery.isError || policyQuery.isFetching}>{save.isPending ? 'Guardando...' : 'Guardar configuración'}</Button> : <p className="text-sm text-stone-600">Solo un administrador autorizado puede cambiar el canal.</p>}
        <Button type="button" variant="secondary" disabled={busy || policyQuery.isFetching} onClick={() => void reloadPolicy()}>Recargar configuración</Button>
      </div>
    </form>
    <dialog ref={dialog} id={dialogId} aria-labelledby={`${dialogId}-title`} aria-describedby={`${dialogId}-description`}
      className="m-auto w-[calc(100%_-_2rem)] max-w-lg rounded-[1.45rem] border border-stone-200 bg-white p-5 text-ink shadow-soft backdrop:bg-black/50"
      onCancel={event => { event.preventDefault(); if (!session.isPending) closeDialog(); }}
      onClose={() => { setAction(null); setConfirmed(false); }}>
      <h3 id={`${dialogId}-title`} className="text-lg font-bold">{action ? actionLabels[action] : 'Sesion del canal'}</h3>
      <p id={`${dialogId}-description`} className="mt-3 text-sm leading-6 text-stone-600">{action === 'connect'
        ? 'Se iniciara una vinculacion QR para el canal global. Escanea solo con la cuenta autorizada.'
        : action === 'logout' ? 'Se cerrara la sesion global y sera necesario vincular de nuevo. Afecta a todos los consumidores del sistema.'
          : 'Se desconectara el canal global. Afecta a todos los consumidores del sistema.'}</p>
      <label className="mt-4 flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 accent-brand-500" checked={confirmed}
        disabled={session.isPending} onChange={event => setConfirmed(event.target.checked)} />Confirmo la accion sobre el canal global.</label>
      <div className="mt-4 flex flex-wrap gap-2"><Button type="button" disabled={!confirmed || !canWrite || busy || !status} onClick={() => {
        if (action && confirmed && canWrite && !busy && status && !submissionLock.current) {
          submissionLock.current = true; session.mutate(action);
        }
      }}>{session.isPending ? 'Procesando...' : 'Confirmar'}</Button>
        <Button type="button" variant="secondary" autoFocus disabled={session.isPending} onClick={closeDialog}>Cancelar</Button></div>
    </dialog>
  </Card>;
}
