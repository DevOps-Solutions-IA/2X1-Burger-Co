'use client';

export function SessionRecovery({ compact = false }: { compact?: boolean }) {
  return (
    <div role="status" className={compact
      ? 'fixed inset-x-3 bottom-3 z-50 mx-auto max-w-xl rounded-xl border border-amber-300 bg-white p-3 text-center text-ink shadow-soft'
      : 'flex min-h-dvh flex-col items-center justify-center gap-3 bg-surface px-4 text-center text-ink'}>
      <p>No pudimos verificar la sesión. No es necesario volver a iniciar sesión todavía.</p>
      <button type="button" onClick={() => window.location.reload()}
        className="mt-2 min-h-11 rounded-xl bg-ink px-4 font-semibold text-white">
        Volver a verificar
      </button>
    </div>
  );
}
