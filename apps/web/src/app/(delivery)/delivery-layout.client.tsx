'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { canAccessRoute } from '@/features/auth/access-control';
import { useAuth } from '@/features/auth/auth-provider';
import { SessionRecovery } from '@/features/auth/SessionRecovery';
import { canReadDeliveryWorkspace } from '@/features/delivery/delivery-workspace';

export default function DeliveryLayoutClient({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, loading, bootstrapUnavailable } = useAuth();
  const canAccess = canAccessRoute(pathname ?? '/delivery', user?.permissions) && canReadDeliveryWorkspace(user);

  useEffect(() => {
    if (!loading && !bootstrapUnavailable && !user) router.replace('/delivery/login');
  }, [loading, bootstrapUnavailable, router, user]);

  if (bootstrapUnavailable) return <SessionRecovery />;

  if (loading || !user) return <div role="status" className="flex min-h-dvh items-center justify-center bg-surface px-4">
    <div className="rounded-2xl border border-stone-200 bg-white px-6 py-5 text-center shadow-soft">
      <p className="text-xs font-bold uppercase tracking-widest text-brand-600">Domicilios</p>
      <p className="mt-2 text-base font-semibold text-ink">Cargando sesión…</p>
    </div>
  </div>;

  if (!canAccess) return <div className="flex min-h-dvh items-center justify-center bg-surface px-4 py-6">
    <div className="w-full max-w-xl rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-soft">
      <h1 className="text-xl font-extrabold text-ink">No tienes acceso a las entregas</h1>
      <p className="mt-3 text-sm leading-6 text-stone-600">Solicita al responsable del turno un rol autorizado y los permisos de lectura de pedidos y domicilios.</p>
      <Link href="/" className="mt-5 inline-flex min-h-11 items-center justify-center rounded-xl bg-brand-500 px-5 font-bold text-ink focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100">Volver al inicio</Link>
    </div>
  </div>;

  return <div className="role-viewport min-h-dvh bg-surface">
    <div className="role-frame mx-auto flex min-h-dvh w-full max-w-[1180px] flex-col px-2.5 sm:px-4 lg:px-5"
      style={{ paddingTop: 'max(0.65rem, env(safe-area-inset-top))', paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom))' }}>
      <main className="role-scroll min-w-0 overflow-hidden rounded-[1.45rem] border border-stone-200 bg-white shadow-soft sm:rounded-[1.8rem]">{children}</main>
    </div>
  </div>;
}
