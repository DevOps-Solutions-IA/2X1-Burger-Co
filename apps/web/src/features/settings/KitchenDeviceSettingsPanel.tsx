'use client';

import { Card } from '@/components/ui/card';
import { useAuth } from '@/features/auth/auth-provider';

export function KitchenDeviceSettingsPanel() {
  const { user, loggingOut } = useAuth();
  if (loggingOut || !user?.roles.includes('admin') || !user.permissions.includes('settings.update')) return null;
  return <Card>
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      <a className="font-semibold underline" href="/cocina">Abrir pantalla de cocina sin nombres</a>
      <a className="font-semibold underline" href="/cocina/operativa">Abrir cocina operativa con sesión</a>
    </div>
  </Card>;
}
