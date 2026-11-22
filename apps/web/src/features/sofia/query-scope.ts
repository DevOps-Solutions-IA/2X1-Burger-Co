type SofiaReader = { sub: string; roles: readonly string[]; permissions: readonly string[] };

/** Cache partition only. Server-side authorization remains authoritative. */
export function scopeSofiaQueryKey(key: readonly unknown[], user: SofiaReader | null) {
  return [...key, {
    sofiaReader: user?.sub ?? null,
    roles: user ? [...user.roles].sort() : [],
    permissions: user ? [...user.permissions].sort() : [],
  }] as const;
}
