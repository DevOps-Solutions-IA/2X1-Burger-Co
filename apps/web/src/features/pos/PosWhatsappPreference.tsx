'use client';

import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';

type Status = 'READY' | 'NOT_REGISTERED' | 'CONSENT_REQUIRED' | 'REVOKED' | 'AMBIGUOUS' | 'INACTIVE' | 'INVALID_PHONE';
const statusText: Record<Status, string> = {
  READY: 'Teléfono y preferencia de servicio registrados. Los avisos habilitados se generan automáticamente.',
  NOT_REGISTERED: 'Cliente nuevo para avisos de WhatsApp.',
  CONSENT_REQUIRED: 'No hay una preferencia de servicio registrada.',
  REVOKED: 'El cliente retiró su consentimiento. No se enviarán avisos.',
  AMBIGUOUS: 'Hay identidades contradictorias. Revisa el cliente antes de enviar avisos.',
  INACTIVE: 'El cliente está inactivo.',
  INVALID_PHONE: 'Revisa el teléfono.',
};

export function PosWhatsappPreference({ phone }: { phone: string }) {
  const { user } = useAuth();
  const [attested, setAttested] = useState(false);
  const canRead = Boolean(user?.permissions.includes('orders.read') && user.roles.some(r => ['admin','supervisor','cashier'].includes(r)));
  const canRegister = Boolean(canRead && user?.permissions.includes('orders.update') && user.roles.some(r => ['admin','supervisor'].includes(r)));
  const status = useQuery({
    queryKey: ['pos-service-notice-status', user?.sub, phone],
    queryFn: () => apiFetch<{status:Status}>('/admin/sofia/crm/customers/service-notice-status', {method:'POST',body:JSON.stringify({phone})}),
    enabled: canRead, retry:false, staleTime:0,
  });
  const record = useMutation({
    retry:false,
    mutationFn: async () => {
      if (!canRegister || !attested) throw new Error('Falta registrar la solicitud real del cliente.');
      // Explicit operator attestation is required once, not for each message.
      // Use the existing protected CRM mutation and its audited consent ledger.
      const current = await apiFetch<{status:Status}>('/admin/sofia/crm/customers/service-notice-status',{method:'POST',body:JSON.stringify({phone})});
      if (current.status === 'READY') return;
      if (!['NOT_REGISTERED','CONSENT_REQUIRED'].includes(current.status)) throw new Error('Revisa el estado del cliente.');
      const customer = await apiFetch<{id:string;status:string}>('/admin/sofia/crm/customers/resolve',{method:'POST',body:JSON.stringify({phone})});
      if (customer.status !== 'ACTIVE') throw new Error('Cliente no activo.');
      await apiFetch('/admin/sofia/crm/customers/'+encodeURIComponent(customer.id)+'/consents/opt-in',{
        method:'POST',body:JSON.stringify({purpose:'SERVICE',channel:'WHATSAPP',source:'POS_CUSTOMER_REQUEST',
          evidence:'El operador registra que el cliente solicitó avisos de servicio por WhatsApp. '+new Date().toISOString()}),
      });
    },
    onSuccess: async () => {setAttested(false);await status.refetch();},
  });
  if (!canRead) return null;
  const current = status.data?.status;
  return <div className="mt-2 space-y-2 rounded-xl border border-stone-200 p-3 text-xs" data-testid="pos-whatsapp-preference">
    <p className="font-semibold">Avisos de WhatsApp</p>
    <p role="status" className={current==='READY'?'text-emerald-700':'text-stone-600'}>
      {status.isError?'No se pudo consultar la preferencia. La venta puede continuar.':current?statusText[current]??'Estado no disponible.':'Consultando preferencia registrada…'}
    </p>
    {canRegister && (current==='NOT_REGISTERED'||current==='CONSENT_REQUIRED') ? <>
      <label className="flex items-start gap-2"><input type="checkbox" checked={attested} onChange={e=>setAttested(e.target.checked)} disabled={record.isPending}/>
        El cliente solicitó recibir avisos de servicio por WhatsApp.
      </label>
      <Button type="button" variant="secondary" size="sm" disabled={!attested||record.isPending} onClick={()=>record.mutate()}>Registrar preferencia una vez</Button>
    </>:null}
    {record.isError?<p role="alert" className="text-amber-800">No se pudo registrar la preferencia. Revisa el cliente con el administrador; la venta puede continuar.</p>:null}
  </div>;
}
