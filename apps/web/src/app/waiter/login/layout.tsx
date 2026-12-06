import type { Metadata } from 'next';

export const metadata: Metadata = {
  manifest: '/pwa/waiter.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: '2X1 Meseros' },
};

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
