'use client';

import { useAuth } from '@/features/auth/auth-provider';
import { KitchenDevicePage } from './KitchenDevicePage';
import { KitchenStandby, KitchenTvPage } from './KitchenTvPage';
import { canViewKitchenTv } from './kitchen-queue';

export function KitchenUnifiedPage() {
  const { user, loading, loggingOut } = useAuth();
  if (loading) return <KitchenStandby />;
  return !loggingOut && canViewKitchenTv(user)
    ? <KitchenTvPage />
    : <KitchenDevicePage showStaffLogin={!loggingOut && !user} />;
}
