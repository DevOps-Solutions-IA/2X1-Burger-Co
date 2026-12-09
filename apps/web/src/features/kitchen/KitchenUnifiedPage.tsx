'use client';

import { useAuth } from '@/features/auth/auth-provider';
import { SessionRecovery } from '@/features/auth/SessionRecovery';
import { KitchenDevicePage } from './KitchenDevicePage';
import { KitchenStandby, KitchenTvPage } from './KitchenTvPage';
import { canViewKitchenTv } from './kitchen-queue';

export function KitchenUnifiedPage() {
  const { user, loading, loggingOut, bootstrapUnavailable } = useAuth();
  if (loading) return <KitchenStandby />;
  if (bootstrapUnavailable) return (
    <>
      <KitchenDevicePage />
      <SessionRecovery compact />
    </>
  );
  return !loggingOut && canViewKitchenTv(user)
    ? <KitchenTvPage />
    : <KitchenDevicePage showStaffLogin={!loggingOut && !user} />;
}
