'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/features/auth/auth-provider';
import { resolveDefaultRoute } from '@/features/auth/access-control';
import { kitchenStaffLoginDestination } from '@/features/kitchen/kitchen-queue';

const formSchema = z.object({
  email: z.string().email('Escribe un correo válido.'),
  password: z.string().min(8, 'La contraseña debe tener al menos 8 caracteres.'),
});

type FormValues = z.infer<typeof formSchema>;

export default function LoginPage() {
  const router = useRouter();
  const { user, loading, login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      email: '',
      password: '',
    },
  });

  useEffect(() => {
    if (!loading && user) {
      router.replace(kitchenStaffLoginDestination(user, window.location.search) ?? resolveDefaultRoute(user));
    }
  }, [loading, router, user]);

  return (
    <div
      data-testid="login-total-black-shell"
      className="login-viewport relative min-h-dvh overflow-x-hidden bg-black px-4 py-5 text-stone-50 sm:px-6 lg:py-6"
    >
      <div className="login-grid relative mx-auto grid min-h-[calc(100dvh-2.5rem)] max-w-6xl items-center gap-8 lg:grid-cols-[1fr_420px] lg:gap-12">
        <section
          data-testid="login-brand-panel"
          className="login-section flex items-center justify-center px-4 py-8 lg:py-0"
          aria-labelledby="login-brand-heading"
        >
          <div className="login-mark w-full max-w-[480px]">
            <Image
              src="/brand/sidebar-logo.png"
              alt="2X1 Burger Co."
              width={500}
              height={180}
              priority
              className="h-auto w-full object-contain"
            />
          </div>
        </section>

        <section className="login-section flex items-center justify-center px-4">
          <Card className="login-card relative w-full max-w-lg overflow-hidden border-brand-500/20 bg-black p-8 text-stone-50 lg:p-10">
            <p className="text-sm uppercase tracking-[0.28em] text-brand-500 font-bold">Acceso</p>
            <h2 className="mt-3 text-[1.9rem] font-bold text-white">Iniciar sesión</h2>

            <form
              className="login-form mt-8 space-y-5"
              onSubmit={handleSubmit(async (values) => {
                try {
                  setError(null);
                  const search = window.location.search;
                  const user = await login(values.email, values.password);
                  router.push(kitchenStaffLoginDestination(user, search) ?? resolveDefaultRoute(user));
                } catch (caughtError) {
                  setError(caughtError instanceof Error ? caughtError.message : 'No pudimos iniciar la sesión. Intenta de nuevo.');
                }
              })}
            >
              <div>
                <label className="mb-2 block text-sm font-medium text-stone-200">Correo electrónico</label>
                <Input
                  data-testid="login-email"
                  {...register('email')}
                  placeholder="tu@correo.com"
                  className="border-white/12 bg-black text-stone-50 placeholder:text-stone-500 focus:border-brand-500 focus:bg-black focus:ring-brand-500/20"
                />
                {errors.email ? <p className="mt-2 text-sm text-red-400">{errors.email.message}</p> : null}
              </div>

              <div>
                <label className="mb-2 block text-sm font-medium text-stone-200">Contraseña</label>
                <Input
                  data-testid="login-password"
                  {...register('password')}
                  type="password"
                  placeholder="Ingresa tu contraseña"
                  className="border-white/12 bg-black text-stone-50 placeholder:text-stone-500 focus:border-brand-500 focus:bg-black focus:ring-brand-500/20"
                />
                {errors.password ? <p className="mt-2 text-sm text-red-400">{errors.password.message}</p> : null}
              </div>

              {error ? (
                <p
                  role="alert"
                  data-testid="login-error"
                  className="rounded-2xl border border-red-400/25 bg-red-950/45 px-4 py-3 text-sm text-red-300"
                >
                  {error}
                </p>
              ) : null}

              <Button
                data-testid="login-submit"
                type="submit"
                size="lg"
                className="w-full"
                disabled={loading || isSubmitting}
              >
                {isSubmitting ? 'Entrando...' : 'Entrar al sistema'}
              </Button>
            </form>

            <nav aria-label="Otros accesos" className="mt-5 grid grid-cols-2 gap-2 border-t border-white/10 pt-4">
              <Link href="/waiter/login" aria-label="Acceso para meseros" className="flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] px-1.5 py-2 text-center text-[12px] font-semibold text-brand-500 transition hover:border-brand-500/40 hover:bg-brand-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:gap-2 sm:text-sm">
                <span>Meseros</span>
                <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
              </Link>
              <Link href="/delivery/login" aria-label="Acceso para domiciliarios" className="flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] px-1.5 py-2 text-center text-[12px] font-semibold text-brand-500 transition hover:border-brand-500/40 hover:bg-brand-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 sm:gap-2 sm:text-sm">
                <span>Domiciliarios</span>
                <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
              </Link>
            </nav>
          </Card>
        </section>
      </div>
    </div>
  );
}
