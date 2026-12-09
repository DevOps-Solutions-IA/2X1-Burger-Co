'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  clearAccessToken,
  deliveryLoginRequest,
  expireCurrentSession,
  loginRequest,
  logoutRequest,
  meRequest,
  onSessionExpired,
  setAccessToken,
  refreshSessionForBootstrap,
  waiterLoginRequest,
} from '@/lib/api';

interface AuthUser {
  sub: string;
  email: string;
  fullName: string;
  lastLoginAt?: string | null;
  roles: string[];
  permissions: string[];
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  loggingOut: boolean;
  bootstrapUnavailable: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  loginWaiter: (name: string, accessCode: string) => Promise<AuthUser>;
  loginDelivery: (name: string, accessCode: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isTransientBootstrapError(error: unknown) {
  return !(error instanceof ApiError) || error.status === 0 || error.status === 408 ||
    error.status === 429 || error.status >= 500;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);
  const [bootstrapUnavailable, setBootstrapUnavailable] = useState(false);
  const queryClient = useQueryClient();
  const lastSessionToastAt = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // A timeout or gateway error does not tell us if the server rotated
        // the credential. Never automatically replay the refresh POST.
        const refresh = await refreshSessionForBootstrap();
        if (cancelled) return;
        if (!refresh.refreshed) {
          setBootstrapUnavailable(refresh.failureReason === 'transient');
          return;
        }

        // Only retry the idempotent profile read, and never rotate again.
        for (let attempt = 0; attempt < 2; attempt++) {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          try {
            const profile = await meRequest({ bootstrap: true, signal: controller.signal });
            if (!cancelled) setUser(profile);
            return;
          } catch (error) {
            if (!isTransientBootstrapError(error) || attempt === 1) throw error;
          } finally {
            clearTimeout(timeout);
          }
          await new Promise(resolve => setTimeout(resolve, 400));
          if (cancelled) return;
        }
      } catch (error) {
        if (cancelled) return;
        clearAccessToken();
        setUser(null);
        setBootstrapUnavailable(isTransientBootstrapError(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(
    () =>
      onSessionExpired((reason) => {
        setBootstrapUnavailable(false);
        clearAccessToken();
        setUser(null);
        const now = Date.now();
        if (now - lastSessionToastAt.current > 3000) {
          toast.error(
            reason === 'cash_closed'
              ? 'El turno de meseros se cerró porque la caja fue cerrada.'
              : 'Tu sesión expiró. Inicia sesión nuevamente.',
          );
          lastSessionToastAt.current = now;
        }
      }),
    [],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      loggingOut,
      bootstrapUnavailable,
      login: async (email: string, password: string) => {
        const result = await loginRequest(email, password);
        setAccessToken(result.accessToken);
        setUser(result.user);
        setLoggingOut(false);
        setBootstrapUnavailable(false);
        return result.user;
      },
      loginWaiter: async (name: string, accessCode: string) => {
        const result = await waiterLoginRequest(name, accessCode);
        setAccessToken(result.accessToken);
        setUser(result.user);
        setLoggingOut(false);
        setBootstrapUnavailable(false);
        return result.user;
      },
      loginDelivery: async (name: string, accessCode: string) => {
        const result = await deliveryLoginRequest(name, accessCode);
        setAccessToken(result.accessToken);
        setUser(result.user);
        setLoggingOut(false);
        setBootstrapUnavailable(false);
        return result.user;
      },
      logout: async () => {
        // Cancel dashboard and topbar reads before revoking the token.
        // Preserve financial mutations and the awaited logout POST.
        setLoggingOut(true);
        try {
          await Promise.all([
            'sale-counters',
            'reports-operational',
            'current-cash',
            'inventory-movements',
          ].map(key =>
            queryClient.cancelQueries({
              queryKey: [key],
              exact: true,
            })
          ));
        } catch (cancelError) {
          // A read-only cancellation error must never skip server-side revocation.
          console.warn('No se pudo cancelar la consulta de ventas al salir:', cancelError);
        }
        try {
          await logoutRequest();
        } catch (error) {
          // Degradacion controlada: si el servidor no responde, limpiamos estado local igualmente
          console.error('Error al cerrar sesion en el servidor:', error);
        } finally {
          clearAccessToken();
          setUser(null);
        }
      },
      refreshProfile: async () => {
        try {
          const profile = await meRequest();
          setUser(profile);
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            clearAccessToken();
            setUser(null);
            return;
          }

          throw error;
        }
      },
    }),
    [loading, user, loggingOut, bootstrapUnavailable, queryClient],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }

  return context;
}

export { expireCurrentSession };
