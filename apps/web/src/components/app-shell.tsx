'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  Package2,
  Boxes,
  ShoppingCart,
  Wallet,
  ReceiptText,
  LogOut,
  Store,
  ChefHat,
  Truck,
  PiggyBank,
  Tags,
  Users,
  Settings,
  Armchair,
  Bot,
  Menu,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/features/auth/auth-provider';
import { hasPermission } from '@/features/auth/access-control';
import { canShowSofiaNavigation } from './app-shell-navigation';
import { SaleCounters } from './sale-counters';

const navSections = [
  {
    title: 'Operación',
    items: [
      { href: '/dashboard', label: 'Inicio', icon: LayoutDashboard },
      { href: '/pos', label: 'Punto de venta', icon: ShoppingCart, permission: 'sales.read' },
      { href: '/tables', label: 'Mesas', icon: Armchair, permission: 'tables.read' },
      { href: '/deliveries', label: 'Domicilios', icon: Truck, permission: 'delivery.read' },
      { href: '/sofia', label: 'Sofía', icon: Bot, permission: 'orders.read' },
      { href: '/cash', label: 'Caja', icon: Wallet, permission: 'cash.read' },
      { href: '/reports', label: 'Reportes e histórico', icon: ReceiptText, permission: 'reports.read' },
    ],
  },
  {
    title: 'Abastecimiento',
    items: [
      { href: '/inventory', label: 'Inventario', icon: Boxes, permission: 'inventory.read' },
      { href: '/purchases', label: 'Compras', icon: Store, permission: 'purchases.read' },
      { href: '/expenses', label: 'Gastos', icon: PiggyBank, permission: 'expenses.read' },
      { href: '/suppliers', label: 'Proveedores', icon: Truck, permission: 'suppliers.read' },
    ],
  },
  {
    title: 'Catálogo',
    items: [
      { href: '/products', label: 'Productos', icon: Package2, permission: 'products.read' },
      { href: '/ingredients', label: 'Insumos', icon: ChefHat, permission: 'ingredients.read' },
      { href: '/categories', label: 'Categorías', icon: Tags, permission: 'categories.read' },
      { href: '/recipes', label: 'Recetas', icon: ChefHat, permission: 'recipes.read' },
    ],
  },
  {
    title: 'Administración',
    items: [
      { href: '/users', label: 'Usuarios', icon: Users, permission: 'users.read' },
      { href: '/settings', label: 'Configuración', icon: Settings, permission: 'settings.read' },
    ],
  },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout, loggingOut } = useAuth();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const closeMobileNav = useCallback(() => {
    setMobileNavOpen(false);
    requestAnimationFrame(() => menuButton.current?.focus({ preventScroll: true }));
  }, []);

  // Cerrar navegación móvil al navegar
  useEffect(() => {
    setMobileNavOpen(false);
  }, [pathname]);

  // A tablet can rotate while the drawer is open. Restore the desktop layout
  // and release scroll locking when crossing the persistent-sidebar breakpoint.
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1280px)');
    const closeOnDesktop = () => { if (desktop.matches) setMobileNavOpen(false); };
    desktop.addEventListener('change', closeOnDesktop);
    closeOnDesktop();
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);

  useEffect(() => {
    if (!mobileNavOpen) return;
    drawerClose.current?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMobileNav();
      } else if (e.key === 'Tab') {
        const controls = drawer.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)');
        const first = controls?.[0];
        const last = controls?.[controls.length - 1];
        const boundary = e.shiftKey ? first : last;
        if (boundary && document.activeElement === boundary) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [closeMobileNav, mobileNavOpen]);

  // Bloquear scroll del body cuando el drawer móvil está abierto
  useEffect(() => {
    if (!mobileNavOpen) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = overflow; };
  }, [mobileNavOpen]);

  const visibleNavSections = navSections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) =>
        hasPermission(user?.permissions, item.permission)
        && (!(item.href === '/sofia' || item.href.startsWith('/sofia/')) || canShowSofiaNavigation(user)),
      ),
    }))
    .filter((section) => section.items.length > 0);
  const today = new Date().toLocaleDateString('es-CO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const shortToday = new Date().toLocaleDateString('es-CO', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const primaryRole = user?.roles[0]
    ? user.roles[0]
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (char) => char.toUpperCase())
    : 'Sesión activa';

  return (
    <div className="operational-shell min-h-dvh min-w-0 bg-surface text-ink">
      {/* Backdrop overlay para móvil */}
      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-[55] bg-black/30 backdrop-blur-sm xl:hidden"
          onClick={closeMobileNav}
          aria-hidden="true"
        />
      ) : null}

      <div className="operational-frame mx-auto min-h-dvh min-w-0 w-full max-w-[1600px] px-2 py-3 sm:px-4 sm:py-4 lg:h-dvh lg:overflow-hidden xl:px-6">
        {/* Sidebar: overlay en móvil, fijo en desktop */}
        <aside
          ref={drawer}
          id="primary-navigation"
          role={mobileNavOpen ? 'dialog' : 'navigation'}
          aria-modal={mobileNavOpen || undefined}
          aria-label={mobileNavOpen ? 'Panel de navegación' : 'Navegación principal'}
          className={cn(
            'rounded-[2rem] border border-white/[0.06] bg-black px-5 py-5 text-stone-100 shadow-2xl transition-transform duration-200',
            'xl:fixed xl:bottom-4 xl:top-4 xl:flex xl:w-[280px] xl:flex-col xl:[left:max(1.5rem,calc((100vw-1600px)/2+1.5rem))]',
            'fixed inset-y-4 left-4 right-4 z-[55] max-w-[24rem] overflow-y-auto hide-scrollbar xl:max-w-none',
            'max-xl:overscroll-contain max-xl:px-3 max-xl:py-3 motion-reduce:transition-none',
            mobileNavOpen ? 'visible translate-x-0' : 'invisible -translate-x-[calc(100%+2rem)] xl:visible xl:translate-x-0',
          )}
        >
          <div className="flex flex-1 flex-col">
            {/* Logo */}
            <div className="flex shrink-0 justify-center py-4 max-xl:relative max-xl:py-2 max-xl:pr-11">
              <div className="relative w-full max-w-[200px]">
                <Image
                  src="/brand/sidebar-logo.png"
                  alt="2X1 Burger Co."
                  width={160}
                  height={56}
                  priority
                  className="h-auto w-full object-contain object-center"
                />
              </div>
              <button
                ref={drawerClose}
                type="button"
                onClick={closeMobileNav}
                aria-label="Cerrar panel de navegación"
                className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-xl border border-white/15 text-white hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-brand-400 xl:hidden"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {/* Navegación */}
            <p className="hidden px-4 pb-3 text-xs capitalize text-stone-400 max-sm:block">{today}</p>
            <nav className="flex flex-1 flex-col gap-4 overflow-hidden px-1 max-xl:gap-2.5 max-xl:overflow-visible">
              {visibleNavSections.map((section) => (
                <div key={section.title}>
                  <h2 className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-stone-400">
                    {section.title}
                  </h2>
                  <div className="space-y-0.5">
                    {section.items.map((item) => {
                      const Icon = item.icon;
                      const active =
                        pathname === item.href ||
                        pathname?.startsWith(`${item.href}/`) === true;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          aria-current={active ? 'page' : undefined}
                          onClick={mobileNavOpen ? closeMobileNav : undefined}
                          data-testid={`nav-${item.href.replace('/', '') || 'home'}`}
                          className={cn(
                            'group flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-[12.5px] font-medium xl:min-h-0 transition-all duration-200',
                            active
                              ? 'bg-brand-500 text-ink shadow-[0_6px_16px_rgba(255,159,28,0.25)]'
                              : 'text-stone-300 hover:bg-white/[0.06] hover:text-white',
                          )}
                        >
                          <Icon className={cn('h-4 w-4 shrink-0 transition-colors', active ? 'text-ink' : 'text-stone-400 group-hover:text-stone-200')} />
                          <span className="min-w-0 flex-1 break-words leading-snug">{item.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>

            {/* Sesión */}
            <div className="mt-auto border-t border-white/[0.08] px-1 pt-3">
              <div className="flex items-center gap-2.5 rounded-xl bg-white/[0.04] px-3 py-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-500 text-[11px] font-bold text-ink">
                  {user?.fullName?.charAt(0)?.toUpperCase() ?? 'U'}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-semibold text-white">
                    {user?.fullName ?? 'Usuario activo'}
                  </p>
                  <p className="truncate text-[10px] text-stone-400">{primaryRole}</p>
                </div>
                <button
                  type="button"
                  aria-label="Cerrar sesión"
                  aria-busy={loggingOut}
                  disabled={loggingOut}
                  onClick={async () => {
                    await logout();
                    router.push('/login');
                  }}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-stone-400 xl:h-8 xl:w-8 transition hover:bg-white/[0.08] hover:text-white"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </aside>

        <div className="operational-column min-h-0 min-w-0 lg:h-[calc(100dvh-2rem)] xl:ml-[296px]" inert={mobileNavOpen}>
          <div className="operational-stack min-h-0 min-w-0 lg:h-full lg:overflow-y-auto lg:pr-1">
            <header data-testid="operational-header" className="operational-header sticky top-0 z-30 pb-3 max-xl:pb-2">
              <div className="operational-header-backdrop absolute inset-x-0 inset-y-0 rounded-[2rem] bg-surface" />
              <div className="operational-header-bar relative flex items-center gap-2 rounded-[1.6rem] border border-white/[0.08] bg-black px-2.5 py-2 shadow-2xl sm:gap-3 sm:px-4 sm:py-2.5 xl:rounded-[2rem] xl:px-6 xl:py-3">
                <button
                  ref={menuButton}
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  aria-label="Abrir menú de navegación"
                  aria-expanded={mobileNavOpen}
                  aria-controls="primary-navigation"
                  aria-haspopup="dialog"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/[0.08] text-white hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-brand-400 xl:hidden"
                >
                  <Menu className="h-5 w-5" aria-hidden="true" />
                </button>
                <div className="min-w-0 flex-1 xl:flex-none">
                  <p className="truncate text-[11px] font-semibold capitalize leading-tight text-white max-sm:hidden">{today}</p>
                  <p className="truncate text-[10px] font-medium uppercase leading-tight tracking-[0.16em] text-stone-400 max-sm:hidden">Jornada actual</p>
                  <p className="truncate text-[11px] font-semibold capitalize leading-tight text-white sm:hidden">{shortToday}</p>
                </div>
                <SaleCounters />
              </div>
            </header>

            <div className="operational-scroll min-w-0">
            <main
              id="main-content"
              data-testid="app-main"
              className="min-w-0 overflow-hidden rounded-[1.25rem] border border-stone-200 bg-white shadow-soft sm:rounded-[2rem]"
              tabIndex={-1}
            >
              {children}
            </main>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
