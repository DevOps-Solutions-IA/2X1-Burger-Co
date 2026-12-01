import { ConflictException } from '@nestjs/common';

// A database with more than one OPEN session is an integrity incident, not a
// preference for the newest session. Callers fetch at most two matching rows.
export function singleOpenCashSession<T>(sessions: readonly T[]): T | null {
  if (sessions.length > 1) {
    throw new ConflictException({
      code: 'MULTIPLE_OPEN_CASH_SESSIONS',
      message: 'Existen varias sesiones de caja abiertas. Se requiere conciliación antes de continuar.',
    });
  }
  return sessions[0] ?? null;
}
