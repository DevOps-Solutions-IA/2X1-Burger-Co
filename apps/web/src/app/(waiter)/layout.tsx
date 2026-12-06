import type { Metadata } from 'next';

export const metadata: Metadata = {
  manifest: '/pwa/waiter.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: '2X1 Meseros' },
};

import WaiterLayoutClient from './waiter-layout.client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default function WaiterLayout({ children }: { children: React.ReactNode }) {
  return <WaiterLayoutClient>{children}</WaiterLayoutClient>;
}
