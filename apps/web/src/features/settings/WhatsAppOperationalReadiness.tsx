'use client';

import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiFetchSchema } from '@/lib/api';
import { useAuth } from '@/features/auth/auth-provider';

const statusSchema = z.object({
  status: z.literal('NOT_READY'),
  autoSendingActive: z.literal(false),
  rolloutEnabled: z.boolean(),
  rolloutStarted: z.boolean(),
  testRecipientConfigured: z.boolean(),
  socketConnected: z.boolean(),
  verifiedProviderAccountPresent: z.boolean(),
  conversationBindingPresent: z.boolean(),
  workerEnabled: z.boolean(),
  sofiaDisabled: z.boolean(),
  blockers: z.array(z.string().max(100)).max(20),
});

const noticeLabels: Record<string, string> = {
  ORDER_NOTICES_DISABLED: 'Los avisos operativos de las comandas siguen desactivados.',
  ROLLOUT_START_REQUIRED: 'Falta definir la fecha autorizada de inicio de los avisos.',
  TEST_RECIPIENT_NOT_CONFIGURED: 'Falta registrar el único número autorizado para recibir pruebas.',
  LIVE_WHATSAPP_SOCKET_NOT_CONNECTED: 'WhatsApp no ha confirmado una conexión real activa.',
  VERIFIED_PROVIDER_ACCOUNT_REQUIRED: 'No existe cuenta proveedora verificada en el sistema.',
  BOUND_CONVERSATION_REQUIRED: 'No existe una conversación vinculada a un destinatario autorizado.',
  NOTIFICATION_OUTBOX_WORKER_DISABLED: 'El procesador de avisos está desactivado.',
  SIGNED_LOCAL_PILOT_AUTHORIZATION_REQUIRED: 'Falta verificar el permiso firmado del piloto para recogida y reparto.',
  SIGNED_COMMERCIAL_AUTHORIZATION_REQUIRED: 'Falta un permiso comercial firmado y vigente para esta versión.',
  COMMERCIAL_AUTHORIZATION_NOT_CERTIFIED: 'La autorización comercial definitiva aún no está certificada; la conexión QR no concede permiso de envío.',
  ADMIN_APPROVAL_STILL_REQUIRED: 'El envío actual todavía exige aprobación administrativa adicional.',
  SOFIA_SEPARATION_NOT_CONFIRMED: 'Debe verificarse que SOFIA y sus automatizaciones estén desactivadas.',
};

export function WhatsAppOperationalReadiness() {
  const { user, loading } = useAuth();
  const canRead = !loading && Boolean(user?.permissions.includes('settings.read')
    && user.roles.some(role => ['admin', 'supervisor'].includes(role)));
  const status = useQuery({
    queryKey: ['settings', 'whatsapp-order-notices-readiness', user?.sub],
    enabled: canRead,
    queryFn: () => apiFetchSchema('/settings/whatsapp/order-notices/readiness', statusSchema),
    refetchInterval: 15_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  if (!canRead) return null;
  return <section aria-label="Validación operativa de avisos al cliente"
    data-testid="whatsapp-operational-readiness" className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
    <div>
      <h3 className="text-sm font-bold text-ink">Avisos operativos de comandas</h3>
      <p className="mt-1 text-xs leading-5 text-stone-600">
        SERVIDA preparará el aviso de recogida; el reparto en camino se notifica cuando salga el domiciliario.
        Este panel no conecta WhatsApp ni envía mensajes.
      </p>
    </div>
    {status.isPending ? <p role="status" className="text-sm text-stone-600">Verificando conexión y seguridad…</p> : null}
    {status.isError ? <p role="alert" className="text-sm font-semibold text-red-800">
      No fue posible verificar la preparación de los avisos. No consideres habilitados los envíos.
    </p> : null}
    {status.data ? <div className="space-y-3">
      <p role="status" className="text-sm font-semibold text-amber-800">
        Envío automático real pendiente de habilitación y validación. No se ha confirmado ningún mensaje.
      </p>
      <ul className="list-inside list-disc space-y-1 text-xs leading-5 text-stone-600">
        {status.data.blockers.map((item, index) => <li key={index}>
          {noticeLabels[item] ?? 'Existe una condición de seguridad pendiente de verificar.'}
        </li>)}
      </ul>
      <p className="text-xs font-semibold text-stone-600">
        SOFIA: {status.data.sofiaDisabled ? 'desactivada' : 'requiere revisión'}
      </p>
    </div> : null}
  </section>;
}
