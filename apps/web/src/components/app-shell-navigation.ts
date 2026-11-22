// Navigation eligibility only; permissions and route/API guards remain authoritative.
export function canShowSofiaNavigation(user: { roles: string[] } | null | undefined) {
  if (!user) return false;
  return !user.roles.includes('cashier')
    || user.roles.some((role) => role === 'admin' || role === 'supervisor');
}
