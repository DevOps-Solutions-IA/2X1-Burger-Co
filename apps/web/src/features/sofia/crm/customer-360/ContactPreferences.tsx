'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useSofiaCrmRevokeOptIn } from '@/features/sofia/queries';
import type { SofiaCrmCustomerDetail } from '@/features/sofia/contracts';

export function ContactPreferences({customer}:{customer:SofiaCrmCustomerDetail}) {
  const [requested,setRequested]=useState(false);
  const [note,setNote]=useState('');
  const revoke=useSofiaCrmRevokeOptIn();
  const latest=customer.consents.filter(c=>c.purpose==='SERVICE'&&c.channel==='WHATSAPP')
    .sort((a,b)=>b.version-a.version)[0];
  return <Card className="border-stone-200">
    <details>
      <summary className="cursor-pointer text-xs font-semibold text-stone-600">Preferencias de contacto</summary>
      <p className="mt-2 text-xs text-stone-600">Los avisos de pedidos no requieren aprobación. Solo registra aquí una solicitud expresa de dejar de recibir mensajes.</p>
      {latest?.status==='REVOKED'?<p className="mt-2 text-xs font-semibold">El cliente solicitó no recibir avisos de servicio por WhatsApp.</p>:<form className="mt-3 space-y-2" onSubmit={e=>{
        e.preventDefault();
        if(!requested||!note.trim()||revoke.isPending)return;
        revoke.mutate({customerId:customer.id,purpose:'SERVICE',channel:'WHATSAPP',source:'CUSTOMER_STOP_REQUEST',evidence:note.trim()},
          {onSuccess:()=>{setRequested(false);setNote('');}});
      }}>
        <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={requested} onChange={e=>setRequested(e.target.checked)}/> El cliente pidió expresamente dejar de recibir avisos.</label>
        <textarea aria-label="Referencia de la solicitud del cliente" className="w-full rounded-lg border border-stone-200 p-2 text-sm" placeholder="Referencia de la solicitud" value={note} onChange={e=>setNote(e.target.value)} />
        <Button type="submit" variant="secondary" size="sm" disabled={!requested||!note.trim()||revoke.isPending}>Registrar solicitud</Button>
        {revoke.isError?<p role="alert" className="text-xs text-red-700">No se pudo registrar la solicitud.</p>:null}
        {revoke.isSuccess?<p role="status" className="text-xs">Solicitud registrada.</p>:null}
      </form>}
    </details>
  </Card>;
}
