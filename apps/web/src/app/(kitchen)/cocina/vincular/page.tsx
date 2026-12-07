import type { Metadata } from 'next';
import { KitchenDevicePairingPage } from '@/features/kitchen/KitchenDevicePairingPage';

export const metadata: Metadata = {
  title: 'Vincular pantalla de cocina | 2X1 Burger Co',
  robots: { index: false, follow: false },
};

export default function CocinaVincularPage() {
  return <KitchenDevicePairingPage />;
}
