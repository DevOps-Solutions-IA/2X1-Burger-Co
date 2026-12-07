'use client';

import { useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

export function KitchenDevicePairingPage() {
  const codeInput = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = codeInput.current;
    if (!input || inFlight.current) return;
    if (window.location.protocol !== 'https:') {
      setError('Abre esta página en el dominio HTTPS de la operación.');
      return;
    }
    const code = input.value.trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) {
      setError('Ingresa el código completo de Configuración.');
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError(null);
    input.value = '';
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/kitchen-display/pair', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      if (response.ok) {
        window.location.replace('/cocina');
        return;
      }
      setError(response.status === 401 ? 'El código venció, ya se usó o es incorrecto.'
        : response.status === 429 ? 'Demasiados intentos. Espera un minuto.'
          : 'No se pudo confirmar la vinculación.');
    } catch {
      setError('No se pudo confirmar la vinculación. Abre Cocina para comprobar el acceso antes de pedir otro código.');
    } finally {
      window.clearTimeout(timeout);
      inFlight.current = false;
      setPending(false);
    }
  }

  return <main id="main-content" className="grid min-h-dvh place-items-center p-4">
    <Card className="w-full max-w-md space-y-4">
      <h1 className="text-xl font-extrabold text-ink">Vincular pantalla de cocina</h1>
      <p className="text-sm text-stone-700">Ingresa el código generado en Configuración desde el navegador que se usará en cocina.</p>
      <form method="post" onSubmit={pair} className="space-y-4">
        <Field label="Código de vinculación" error={error}>
          <Input ref={codeInput} autoComplete="off" autoCapitalize="none" autoCorrect="off"
            spellCheck={false} maxLength={64} required disabled={pending} />
        </Field>
        <Button type="submit" disabled={pending}>{pending ? 'Vinculando…' : 'Vincular pantalla'}</Button>
      </form>
      <a href="/cocina/pantalla" className="inline-flex min-h-11 items-center text-sm font-semibold underline">Abrir Cocina</a>
    </Card>
  </main>;
}
