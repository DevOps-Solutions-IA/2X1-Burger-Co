import type { Metadata } from 'next';

export const metadata: Metadata = {
  manifest: '/pwa/delivery.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: '2X1 Domicilios' },
};

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
