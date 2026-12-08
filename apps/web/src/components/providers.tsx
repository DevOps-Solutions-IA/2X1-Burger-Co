'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type CSSProperties } from 'react';
import { usePathname } from 'next/navigation';
import { Toaster } from 'sonner';
import { AuthProvider } from '@/features/auth/auth-provider';
import { ApiError } from '@/lib/api';
import { ErrorBoundary } from '@/components/error-boundary';

export function Providers({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (failureCount, error) => {
              if (error instanceof ApiError && [400, 401, 403, 404, 429].includes(error.status)) {
                return false;
              }

              return failureCount < 1;
            },
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  const anonymousKitchen = pathname === '/TV' || pathname === '/cocina' ||
    (pathname?.startsWith('/cocina/') && pathname !== '/cocina/operativa');
  if (anonymousKitchen) {
    return <ErrorBoundary>{children}</ErrorBoundary>;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ErrorBoundary>
          {children}
        </ErrorBoundary>
        <Toaster
          richColors
          position="top-right"
          // Explicit WCAG-AA dark text on Sonner's pale success/info/warning/error
          // backgrounds. Inline CSS variables override Sonner's light defaults
          // while preserving each notification type's semantic color.
          style={{
            '--success-text': '#14532d',
            '--info-text': '#1e3a8a',
            '--warning-text': '#78350f',
            '--error-text': '#7f1d1d',
          } as CSSProperties}
        />
      </AuthProvider>
    </QueryClientProvider>
  );
}
