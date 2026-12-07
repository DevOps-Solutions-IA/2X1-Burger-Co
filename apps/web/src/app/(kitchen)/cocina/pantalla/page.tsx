import type { Metadata } from 'next';
import { KitchenDevicePage } from '@/features/kitchen/KitchenDevicePage';

export const metadata: Metadata = {
  title: 'Pantalla de cocina | 2X1 Burger Co',
  robots: { index: false, follow: false },
};

export default function CocinaPantallaPage() {
  return <KitchenDevicePage deviceOnly />;
}
