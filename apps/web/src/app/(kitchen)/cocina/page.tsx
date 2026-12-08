import type { Metadata } from 'next';
import { KitchenUnifiedPage } from '@/features/kitchen/KitchenUnifiedPage';

export const metadata: Metadata = {
  title: 'Cocina | 2X1 Burger Co',
  robots: { index: false, follow: false },
};

export default function CocinaPage() {
  return <KitchenUnifiedPage />;
}
