import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: '2X1 Burger Co',
    short_name: '2X1 Burger',
    description: 'Centro operativo de 2X1 Burger Co.',
    start_url: '/login',
    scope: '/',
    display: 'standalone',
    background_color: '#F8F8F8',
    theme_color: '#E09F3E',
    lang: 'es-CO',
    categories: ['food', 'business', 'productivity'],
    icons: [
      {
        src: '/pwa/brand-icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/pwa/brand-icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      { src: '/pwa/brand-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
