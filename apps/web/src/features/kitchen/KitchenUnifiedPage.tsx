'use client';

// One read-only board for every browser, independent of user authentication.
import { KitchenDevicePage } from './KitchenDevicePage';

export function KitchenUnifiedPage() {
  return <KitchenDevicePage />;
}
