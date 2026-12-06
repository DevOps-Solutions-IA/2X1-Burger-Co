import type { Metadata } from 'next';

export const metadata: Metadata = {
  manifest: '/pwa/delivery.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: '2X1 Domicilios' },
};

import DeliveryLayoutClient from './delivery-layout.client';

export default function DeliveryLayout({ children }: { children: React.ReactNode }) {
  return <DeliveryLayoutClient>{children}</DeliveryLayoutClient>;
}
