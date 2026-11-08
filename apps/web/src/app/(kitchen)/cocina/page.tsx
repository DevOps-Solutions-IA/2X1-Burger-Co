import type { Metadata } from 'next';
import { KitchenTvPage } from '@/features/kitchen/KitchenTvPage';

export const metadata: Metadata = {
  title: 'Cocina | 2X1 Burger Co',
  robots: { index: false, follow: false },
};

export default function CocinaPage() {
  return <KitchenTvPage />;
}
