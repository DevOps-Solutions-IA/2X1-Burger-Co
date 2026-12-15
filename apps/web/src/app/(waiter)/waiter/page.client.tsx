'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Image from 'next/image';
import { useRouter, useSearchParams } from 'next/navigation';
import { LogOut, Search, X, ShoppingBag, ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import type { ReactNode } from 'react';
import { ApiError, apiFetch, subscribeOperationalStream } from '@/lib/api';
import { formatCurrency, formatNumber as _formatNumber, matchesSearch as _matchesSearch } from '@/lib/format';
import { getOperationalOrderDisplayCode as _g } from '@/lib/order-display';
import { expireCurrentSession, useAuth } from '@/features/auth/auth-provider';
import { ServeOrderButton } from '@/features/kitchen/ServeOrderButton';
import { CacheStorage, TTL } from '@/lib/cache-storage';
import { WaiterTakeawayComposer } from '@/features/waiter/WaiterTakeawayComposer';
import { filterWaiterCatalog, waiterCatalogCategories, groupWaiterCatalog } from '@/features/waiter/waiter-catalog';
import { waiterWorkspaceKey, readCompatibleWaiterDraft, quarantineWaiterDraft, waiterDraftMatchesOperation, shouldCloseWaiterWorkspace,
  assertWaiterOperationContext, assertWaiterTableAccess, canAccessWaiterTable, isWaiterTableAssignable,
  type WaiterDraftEnvelope } from '@/features/waiter/waiter-workspace-state';

function WaiterCompactBanner({ tone = 'info', title, description, action }: {
  tone?: 'info'|'warning'|'success'|'danger'; title: string; description: string; action?: ReactNode;
}) {
  const closed = title === 'Caja cerrada' || title === 'La caja esta cerrada';
  const colors = tone === 'danger' ? ['#fef2f2','#b91c1c'] : tone === 'warning' ? (closed ? ['#fffbeb','#854d0e'] : ['#fff7ed','#9a3412']) : tone === 'success' ? ['#f0fdf4','#15803d'] : ['#eff6ff','#1e40af'];
  return <div role={tone === 'danger' ? 'alert' : 'status'} data-testid={closed ? 'waiter-table-cash-notice' : 'waiter-table-compact-notice'}
    style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:8,borderRadius:8,padding:'7px 10px',backgroundColor:colors[0],color:colors[1],fontSize:12,lineHeight:'17px',minWidth:0}}>
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{flexShrink:0}}>
      {closed ? <><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></> : <><circle cx="12" cy="12" r="10"/><path d={tone === 'info' ? 'M12 11v5m0-8h.01' : 'M12 8v4m0 4h.01'}/></>}
    </svg>
    <div style={{minWidth:0,flex:'1 1 140px',overflowWrap:'anywhere'}}>{closed ? null : <strong style={{fontWeight:600,display:'block'}}>{title}</strong>}<span>{closed ? 'Abre caja para guardar comandas.' : description}</span></div>
    {action ? <div style={{flexShrink:0}}>{action}</div> : null}
  </div>;
}

function WaiterCashState({ open }: {open: boolean}) {
  return <span data-testid="waiter-table-cash-state" style={{display:'inline-flex',alignItems:'center',gap:5,flexShrink:0,borderRadius:999,padding:'4px 8px',fontSize:11,fontWeight:600,backgroundColor:open?'#173b28':'#392e1c',color:open?'#86efac':'#fcd34d'}}><span aria-hidden="true" style={{width:6,height:6,borderRadius:'50%',backgroundColor:open?'#4ade80':'#fbbf24'}}/>{open?'Caja abierta':'Caja cerrada'}</span>;
}

type TableStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'PAYMENT_PENDING' | 'OUT_OF_SERVICE';
type OrderStatus = 'OPEN' | 'IN_PREPARATION' | 'SERVED' | 'PAYMENT_PENDING';
type ProductBrand = 'HOUSE' | 'COCA_COLA' | 'OTHER';

type DiningTable = {
  id: string;
  label: string;
  area: string | null;
  groupId?: string | null;
  group?: {
    id: string;
    name: string;
    area: string | null;
    color: string | null;
    isActive: boolean;
  } | null;
  capacity: number;
  status: TableStatus;
  isActive: boolean;
  orderTickets?: Array<{
    id: string;
    number: string;
    status: OrderStatus | 'PAID' | 'CANCELLED';
    subtotal: number | string;
    updatedAt: string;
    _count: {
      items: number;
    };
  }>;
};

type Product = {
  waiterPopularityRank?: number | null;
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  kind: 'PREPARED' | 'DIRECT_STOCK';
  brand: ProductBrand;
  salePrice: number | string;
  currentStock: number | string;
  stockMin: number | string;
  trackStock?: boolean;
  category: {
    id: string;
    name: string;
    slug?: string;
  };
};

type ActiveOrder = {
  id: string;
  number: string;
  revision: number;
  status: OrderStatus | 'PAID' | 'CANCELLED';
  servedAt?: string | null;
  type?: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'COUNTER';
  tableId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  notes: string | null;
  subtotal: number | string;
  updatedAt: string;
  createdById: string;
  assignedWaiterId: string | null;
  waiterNameSnapshot?: string | null;
  waiterAccessNameSnapshot?: string | null;
  assignedAt: string | null;
  createdBy: {
    id: string;
    fullName: string;
  };
  assignedWaiter: {
    id: string;
    fullName: string;
  } | null;
  items: Array<{
    productId: string;
    quantity: number | string;
    unitPrice: number | string;
    notes?: string | null;
    product: {
      name: string;
      code: string;
      kind: Product['kind'];
      currentStock: number | string;
      category: {
        name: string;
      };
    };
  }>;
};

type CartItem = {
  productId: string;
  name: string;
  code: string;
  categoryName: string;
  kind: Product['kind'];
  price: number;
  stock: number;
  trackStock?: boolean;
  quantity: number;
  notes?: string | null;
};

type WaiterView = 'home' | 'compose';
type WaiterOrderScope = 'MINE' | 'ALL';
type WaiterTableScope = 'ALL' | 'MINE' | 'FREE';
type WaiterAlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
type WaiterAlertSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

const _orderStatuses: Array<{ value: OrderStatus; label: string }> = [
  { value: 'OPEN', label: 'Abierta' },
  { value: 'IN_PREPARATION', label: 'En preparación' },
  { value: 'SERVED', label: 'Servida' },
  { value: 'PAYMENT_PENDING', label: 'Lista para cobro' },
];

const _quickServiceNotes = ['Para llevar', 'Sin cebolla', 'Primero bebidas', 'Entrega rápida'];
const WAITER_DRAFT_KEY_PREFIX = 'inventory_fastfood_waiter_draft:';
const WAITER_OUTBOX_KEY_PREFIX = 'inventory_fastfood_waiter_outbox:';
const WAITER_TABLES_CACHE_KEY_PREFIX = 'inventory_fastfood_waiter_tables:';
const WAITER_ACTIVE_ORDERS_CACHE_KEY_PREFIX = 'inventory_fastfood_waiter_orders:';
const WAITER_ALERTS_CACHE_KEY_PREFIX = 'inventory_fastfood_waiter_alerts:';
const WAITER_VIEW_PREFS_KEY_PREFIX = 'inventory_fastfood_waiter_view:';

type WaiterDraft = {
  cart: CartItem[];
  customerName: string;
  customerPhone: string;
  notes: string;
  orderStatus: OrderStatus;
  updatedAt: string;
};

type WaiterOutboxOperation = {
  id: string;
  actorId?: string;
  cashSessionId?: string;
  workspace?: string;
  orderId: string | null;
  tableId: string;
  customerName: string;
  customerPhone: string;
  notes: string;
  orderStatus: OrderStatus;
  expectedRevision?: number;
  items: Array<{
    productId: string;
    quantity: number;
    unitPrice: number;
    notes?: string;
  }>;
  takeOwnership?: boolean;
  queuedAt: string;
  attemptCount: number;
  reviewRequired?: boolean;
  lastError?: string | null;
};

type WaiterOperationalAlert = {
  id: string;
  type: string;
  module: string;
  severity: WaiterAlertSeverity;
  status: WaiterAlertStatus;
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
};

type CurrentCashSession = {
  id: string;
};

function getWaiterDraftKey(waiterId: string, tableId: string, cashSessionId: string | null) {
  return `${WAITER_DRAFT_KEY_PREFIX}v2:${encodeURIComponent(waiterWorkspaceKey(waiterId, cashSessionId, tableId))}`;
}

function getWaiterOutboxKey(waiterId: string) {
  return `${WAITER_OUTBOX_KEY_PREFIX}${waiterId}`;
}

function getWaiterTablesCacheKey(waiterId: string) {
  return `${WAITER_TABLES_CACHE_KEY_PREFIX}${waiterId}`;
}

function getWaiterActiveOrdersCacheKey(waiterId: string) {
  return `${WAITER_ACTIVE_ORDERS_CACHE_KEY_PREFIX}${waiterId}`;
}

function getWaiterAlertsCacheKey(waiterId: string) {
  return `${WAITER_ALERTS_CACHE_KEY_PREFIX}${waiterId}`;
}

function getWaiterViewPrefsKey(waiterId: string) {
  return `${WAITER_VIEW_PREFS_KEY_PREFIX}${waiterId}`;
}

function readStoredJson<T>(key: string, fallback: T, ttlMs?: number) {
  if (typeof window === 'undefined') {
    return fallback;
  }

  try {
    if (ttlMs !== undefined) {
      // Intentar leer con CacheStorage (nuevo formato con version y expiracion)
      const cached = CacheStorage.read<T>(key);
      if (cached !== null) return cached;
    }

    // Fallback: leer directo de localStorage (formato anterior)
    const rawValue = window.localStorage.getItem(key);
    if (!rawValue) {
      return fallback;
    }

    return JSON.parse(rawValue) as T;
  } catch {
    return fallback;
  }
}

function writeStoredJson<T>(key: string, value: T, ttlMs?: number) {
  if (typeof window === 'undefined') {
    return;
  }

  if (ttlMs !== undefined) {
    CacheStorage.write(key, value, ttlMs);
    return;
  }

  window.localStorage.setItem(key, JSON.stringify(value));
}

function readWaiterDraft(waiterId: string, tableId: string, cashSessionId: string | null,
  orderId: string | null, revision: number | null) {
  const key = getWaiterDraftKey(waiterId, tableId, cashSessionId);
  const scope = waiterWorkspaceKey(waiterId, cashSessionId, tableId);
  const compatible = (value: unknown) => readCompatibleWaiterDraft<WaiterDraft>(value, scope, orderId, revision, Date.now(), TTL.DRAFT);
  const values = [CacheStorage.readSession(key), CacheStorage.read(key)];
  const draft = values.map(compatible).find(value => value !== null) ?? null;
  if (values.some(value => value !== null && !compatible(value))) quarantineDraft(key);
  return draft;
}

function quarantineDraft(key: string) {
  return quarantineWaiterDraft(CacheStorage, key, `${key}:conflict:${crypto.randomUUID()}`);
}

function writeWaiterDraft(waiterId: string, tableId: string, draft: WaiterDraft, cashSessionId: string | null,
  orderId: string | null, revision: number | null) {
  const key = getWaiterDraftKey(waiterId, tableId, cashSessionId);
  const envelope: WaiterDraftEnvelope<WaiterDraft> = { version: 2,
    workspace: waiterWorkspaceKey(waiterId, cashSessionId, tableId), orderId, revision, data: draft };
  const existing = [CacheStorage.readSession(key), CacheStorage.read(key)];
  if (existing.some(value => value !== null && !readCompatibleWaiterDraft(value, envelope.workspace,
    orderId, revision, Date.now(), TTL.DRAFT)) && !quarantineDraft(key)) return;
  CacheStorage.writeSession(key, envelope);
  CacheStorage.write(key, envelope, TTL.DRAFT);
}

function clearSentWaiterDraft(operation: WaiterOutboxOperation) {
  if (typeof window === 'undefined' || !operation.actorId || !operation.cashSessionId) {
    return;
  }

  const key = getWaiterDraftKey(operation.actorId, operation.tableId, operation.cashSessionId);
  const values = [CacheStorage.readSession(key), CacheStorage.read(key)];
  if (values.some(value => {
    if (value === null) return false;
    const draft = readCompatibleWaiterDraft<WaiterDraft>(value, operation.workspace ?? '', operation.orderId,
      operation.expectedRevision ?? null, Date.now(), TTL.DRAFT);
    return !draft || !waiterDraftMatchesOperation(draft, operation);
  })) { quarantineDraft(key); return; }
  CacheStorage.removeSession(key);
  CacheStorage.remove(key);
}

function readWaiterOutbox(waiterId: string) {
  return readStoredJson<WaiterOutboxOperation[]>(getWaiterOutboxKey(waiterId), [], TTL.DRAFT);
}

function writeWaiterOutbox(waiterId: string, operations: WaiterOutboxOperation[]) {
  writeStoredJson(getWaiterOutboxKey(waiterId), operations, TTL.DRAFT);
}

function getOrderOwnerId(order: Pick<ActiveOrder, 'assignedWaiterId' | 'createdById'>) {
  return order.assignedWaiterId ?? order.createdById;
}

function getOrderOwnerName(order: Pick<ActiveOrder, 'assignedWaiter' | 'createdBy' | 'waiterNameSnapshot'>) {
  return order.waiterNameSnapshot ?? order.assignedWaiter?.fullName ?? order.createdBy.fullName;
}

function _getOrderStatusMeta(status: OrderStatus | 'PAID' | 'CANCELLED') {
  switch (status) {
    case 'OPEN':
      return { label: 'Abierta', tone: 'warning' as const };
    case 'IN_PREPARATION':
      return { label: 'En preparación', tone: 'info' as const };
    case 'SERVED':
      return { label: 'Servida', tone: 'success' as const };
    case 'PAYMENT_PENDING':
      return { label: 'Lista para cobro', tone: 'default' as const };
    case 'PAID':
      return { label: 'Pagada', tone: 'success' as const };
    default:
      return { label: 'Cancelada', tone: 'danger' as const };
  }
}

function getTableStatusMeta(activeOrder: ActiveOrder | null) {
  if (activeOrder) {
    return { label: 'Con servicio', tone: 'info' as const };
  }

  return { label: 'Libre', tone: 'success' as const };
}

function toEditableOrderStatus(status: ActiveOrder['status']): OrderStatus {
  if (status === 'PAID' || status === 'CANCELLED') {
    return 'PAYMENT_PENDING';
  }

  return status;
}

function _toggleNoteSnippet(currentNotes: string, snippet: string) {
  const lines = currentNotes
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const alreadyIncluded = lines.includes(snippet);
  const nextLines = alreadyIncluded
    ? lines.filter((line) => line !== snippet)
    : [...lines, snippet];

  return nextLines.join('\n');
}


function getMinutesSince(isoDate: string) {
  const timestamp = new Date(isoDate).getTime();
  if (Number.isNaN(timestamp)) {
    return 0;
  }

  return Math.max(0, Math.round((Date.now() - timestamp) / 60000));
}

function _getWaiterAlertTone(severity: WaiterAlertSeverity) {
  switch (severity) {
    case 'CRITICAL':
      return 'danger' as const;
    case 'WARNING':
      return 'warning' as const;
    default:
      return 'info' as const;
  }
}

export default function WaiterClientPage() {
  const { user, logout } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const tableIdFromUrl = searchParams?.get('tableId') ?? null;
  const initialViewPrefs = useMemo(() => {
    if (!user?.sub) {
      return { orderScope: 'MINE' as WaiterOrderScope, tableScope: 'ALL' as WaiterTableScope };
    }

    return readStoredJson<{ orderScope?: WaiterOrderScope; tableScope?: WaiterTableScope }>(
      getWaiterViewPrefsKey(user.sub),
      {},
    );
  }, [user?.sub]);

  const [takeawayOpen, setTakeawayOpen] = useState(false);
  const [viewMode, setViewMode] = useState<WaiterView>('home');
  const [urlSelectionEnabled, setUrlSelectionEnabled] = useState(true);
  const [selectedTableId, setSelectedTableId] = useState('');
  const [hydratedOrderId, setHydratedOrderId] = useState<string | null>(null);
  const [hydratedOrderRevision, setHydratedOrderRevision] = useState<number | null>(null);
  const [, setDrinkBrandFilter] = useState<ProductBrand | 'ALL'>('ALL');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [orderStatus, setOrderStatus] = useState<OrderStatus>('OPEN');

  const [activeOrderModalId, setActiveOrderModalId] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<'saved' | 'error' | null>(null);
  const [composeCategory, setComposeCategory] = useState('Combos');
  const [composeSearch, setComposeSearch] = useState('');
  const [modalOrderStatus, setModalOrderStatus] = useState<OrderStatus>('OPEN');
  const [modalOrderRevision, setModalOrderRevision] = useState<number | null>(null);
  const [modalNotes, setModalNotes] = useState('');
  const [modalExtraItems, setModalExtraItems] = useState<CartItem[]>([]);
  const [modalDrinkBrandFilter, setModalDrinkBrandFilter] = useState<ProductBrand | 'ALL'>('ALL');
  const [orderScope, setOrderScope] = useState<WaiterOrderScope>(initialViewPrefs.orderScope ?? 'MINE');
  const [tableScope, setTableScope] = useState<WaiterTableScope>(initialViewPrefs.tableScope ?? 'ALL');
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [browserOnline, setIsOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [draftHydratedTableId, setDraftHydratedTableId] = useState<string | null>(null);
  const [, setSaveRetryPending] = useState(false);
  const [, setModalRetryPending] = useState(false);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [pendingReviewCount, setPendingReviewCount] = useState(0);
  const [isFlushingQueue, setIsFlushingQueue] = useState(false);
  const flushingQueueRef = useRef(false);
  const hadOpenCashRef = useRef(false);

  const tables = useQuery({
    queryKey: ['tables', 'waiter', user?.sub],
    networkMode: 'always',
    enabled: Boolean(user?.sub),
    queryFn: () => apiFetch<DiningTable[]>('/tables/waiter'),
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const activeOrders = useQuery({
    queryKey: ['orders-active', 'waiter', user?.sub],
    networkMode: 'always',
    enabled: Boolean(user?.sub),
    queryFn: () => apiFetch<ActiveOrder[]>('/orders/waiter-active'),
    refetchInterval: 30000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const waiterAlerts = useQuery({
    queryKey: ['operational-alerts', 'waiter', user?.sub],
    networkMode: 'always',
    enabled: Boolean(user?.sub),
    queryFn: () => apiFetch<WaiterOperationalAlert[]>('/orders/operational-alerts?module=waiters'),
    refetchInterval: 10000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const products = useQuery({
    queryKey: ['products', 'sellable', 'waiter', user?.sub],
    networkMode: 'always',
    enabled: Boolean(user?.sub),
    queryFn: () => apiFetch<Product[]>('/products/sellable?waiterRank=1', { cache: 'no-store' }),
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const currentCash = useQuery({
    queryKey: ['cash-current', 'waiter', user?.sub],
    networkMode: 'always',
    enabled: Boolean(user?.sub),
    queryFn: () => apiFetch<CurrentCashSession | null>('/cash-register/current'),
    refetchInterval: 4000,
    retry: false,
  });

  // A local network can reach this authenticated backend even when the
  // browser's Internet-connectivity hint is false. Require a fresh successful
  // read in this mounted workspace; cached data alone is not proof.
  const isOnline = browserOnline || (currentCash.isFetchedAfterMount && currentCash.isSuccess);

  const accessibleTables = useMemo(
    () => (tables.data ?? []).filter(table => canAccessWaiterTable(table, activeOrders.data ?? [], user?.sub)),
    [tables.data, activeOrders.data, user?.sub],
  );
  const availableTables = useMemo(() => accessibleTables.filter(isWaiterTableAssignable), [accessibleTables]);
  const composerTables = useMemo(() => accessibleTables.filter(table => canAccessWaiterTable(table,
    (activeOrders.data ?? []).filter(order => order.status !== 'PAID'), user?.sub)),
  [accessibleTables, activeOrders.data, user?.sub]);
  const reservedActiveOrders = useMemo(() => (activeOrders.data ?? []).filter(order => order.status !== 'PAID'
    && accessibleTables.some(table => table.id === order.tableId && table.status === 'RESERVED'
      && canAccessWaiterTable(table, [order], user?.sub, order.id))), [activeOrders.data, accessibleTables, user?.sub]);
  const tableAccessReady = tables.data !== undefined && activeOrders.data !== undefined && !tables.isError && !activeOrders.isError;
  const tableAccessRef = useRef({ tables: tables.data, orders: activeOrders.data, actorId: user?.sub, ready: false });
  tableAccessRef.current = { tables: tables.data, orders: activeOrders.data, actorId: user?.sub, ready: tableAccessReady };

  const beverageRankSnapshot = useRef<{ scope: string; ranks: Map<string, number | null> } | null>(null);
  const rankScope = takeawayOpen ? 'takeaway' : viewMode === 'compose' ? 'table:' + selectedTableId : '';
  if (!rankScope) beverageRankSnapshot.current = null;
  else if (products.data && beverageRankSnapshot.current?.scope !== rankScope) {
    beverageRankSnapshot.current = { scope: rankScope, ranks: new Map(products.data.map(p => [p.id, p.waiterPopularityRank ?? null])) };
  }
  const frozenRanks = beverageRankSnapshot.current?.ranks;
  const activeProducts = useMemo(() => (products.data ?? []).filter((product) => product.isActive).map(product =>
    frozenRanks ? { ...product, waiterPopularityRank: frozenRanks.get(product.id) ?? null } : product
  ), [products.data, frozenRanks]);

  const composeCategories = useMemo(() => waiterCatalogCategories(activeProducts), [activeProducts]);
  const effectiveComposeCategory = composeCategories.includes(composeCategory) ? composeCategory : 'Todos';

  const composeFilteredProducts = useMemo(() => filterWaiterCatalog(activeProducts, composeCategory, composeSearch), [activeProducts, composeCategory, composeSearch]);

  const composeProductGroups = useMemo(() => groupWaiterCatalog(composeFilteredProducts), [composeFilteredProducts]);

  const _burgerProducts = useMemo(
    () =>
      activeProducts
        .filter((product) => product.kind === 'PREPARED')
        .sort((left, right) => {
          const leftPriority = left.name.toLowerCase().includes('2x1') ? 0 : 1;
          const rightPriority = right.name.toLowerCase().includes('2x1') ? 0 : 1;
          if (leftPriority !== rightPriority) {
            return leftPriority - rightPriority;
          }
          return left.name.localeCompare(right.name, 'es-CO');
        }),
    [activeProducts],
  );

  const beverageProducts = useMemo(
    () => activeProducts.filter((product) => product.kind === 'DIRECT_STOCK'),
    [activeProducts],
  );

  const _drinkBrandTabs = useMemo(() => {
    const tabs: Array<{ value: ProductBrand | 'ALL'; label: string }> = [{ value: 'ALL', label: 'Todas' }];

    if (beverageProducts.some((product) => product.brand === 'COCA_COLA')) {
      tabs.push({ value: 'COCA_COLA', label: 'Coca-Cola' });
    }

    if (beverageProducts.some((product) => product.brand === 'OTHER')) {
      tabs.push({ value: 'OTHER', label: 'Otras' });
    }

    return tabs;
  }, [beverageProducts]);

  const _filteredDrinks = useMemo(
    () => (products.data ?? []).filter((product) => product.isActive),
    [products.data],
  );

  const selectedTable = useMemo(
    () => accessibleTables.find((table) => table.id === selectedTableId) ?? null,
    [accessibleTables, selectedTableId],
  );

  const selectedOrder = useMemo(
    () => activeOrders.data?.find((order) => order.tableId === selectedTableId && order.status !== 'PAID') ?? null,
    [activeOrders.data, selectedTableId],
  );
  const workspaceReady = Boolean(user?.sub && tables.data !== undefined && activeOrders.data !== undefined && currentCash.data !== undefined);
  const workspaceKey = waiterWorkspaceKey(user?.sub ?? '', currentCash.data?.id ?? null, selectedTableId);
  const composerWorkspaceReady = workspaceReady && draftHydratedTableId === workspaceKey
    && hydratedOrderId === (selectedOrder?.id ?? null);
  const composerContextRef = useRef({ workspace: workspaceKey, viewMode,
    data: { cart, customerName, customerPhone, notes, orderStatus } });
  composerContextRef.current = { workspace: workspaceKey, viewMode,
    data: { cart, customerName, customerPhone, notes, orderStatus } };
  const composerOrderIsPaid = selectedOrder?.status === 'PAID' || (activeOrders.data ?? []).some(
    (order) => order.id === hydratedOrderId && order.status === 'PAID',
  );
  const pendingPaidOrders = (activeOrders.data ?? []).filter((order) =>
    user?.sub && order.status === 'PAID' && !order.servedAt && order.type === 'DINE_IN' &&
    order.assignedWaiterId === user.sub && accessibleTables.some((table) => table.id === order.tableId),
  );

  const modalOrder = useMemo(
    () => activeOrders.data?.find((order) => order.id === activeOrderModalId) ?? null,
    [activeOrders.data, activeOrderModalId],
  );
  const modalOrderRef = useRef(modalOrder);
  modalOrderRef.current = modalOrder;

  const _modalTable = useMemo(
    () => accessibleTables.find((table) => table.id === modalOrder?.tableId) ?? null,
    [accessibleTables, modalOrder?.tableId],
  );

  const _modalFilteredDrinks = useMemo(
    () =>
      beverageProducts
        .filter((product) => (modalDrinkBrandFilter === 'ALL' ? true : product.brand === modalDrinkBrandFilter))
        .sort((left, right) => left.name.localeCompare(right.name, 'es-CO')),
    [beverageProducts, modalDrinkBrandFilter],
  );

  const tableOrderMap = useMemo(
    () =>
      new Map(
        (activeOrders.data ?? [])
          .filter((order) => order.tableId && order.status !== 'PAID')
          .map((order) => [order.tableId as string, order]),
      ),
    [activeOrders.data],
  );

  const visibleTables = useMemo(() => {
    const scoped = availableTables.filter((table) => {
      const activeOrder = tableOrderMap.get(table.id) ?? null;
      if (tableScope === 'MINE') {
        return activeOrder ? getOrderOwnerId(activeOrder) === user?.sub : false;
      }

      if (tableScope === 'FREE') {
        return !activeOrder;
      }

      return true;
    });

    return [...scoped].sort((left, right) =>
      left.label.localeCompare(right.label, 'es-CO', { numeric: true, sensitivity: 'base' }) ||
      left.id.localeCompare(right.id),
    );
  }, [availableTables, tableOrderMap, tableScope, user?.sub]);

  const agedOrders = useMemo(
    () =>
      (activeOrders.data ?? [])
        .map((order) => ({
          order,
          ageMinutes: getMinutesSince(order.updatedAt),
        }))
        .filter(({ ageMinutes }) => ageMinutes >= 10)
        .sort((left, right) => right.ageMinutes - left.ageMinutes),
    [activeOrders.data],
  );

  const serviceMetrics = useMemo(() => {
    const configured = availableTables.length;
    const inService = availableTables.filter(table => tableOrderMap.has(table.id)).length;
    const free = Math.max(configured - inService, 0);
    const mine = activeOrders.data?.filter((order) => getOrderOwnerId(order) === user?.sub).length ?? 0;
    const myTables = availableTables.filter((table) => {
      const activeOrder = tableOrderMap.get(table.id) ?? null;
      return activeOrder ? getOrderOwnerId(activeOrder) === user?.sub : false;
    }).length;
    const oldestOrderMinutes = agedOrders[0]?.ageMinutes ?? 0;

    return {
      configured,
      inService,
      free,
      activeOrders: activeOrders.data?.length ?? 0,
      mine,
      myTables,
      agedOrders: agedOrders.length,
      oldestOrderMinutes,
    };
  }, [availableTables, activeOrders.data, agedOrders, tableOrderMap, user?.sub]);

  const _visibleWaiterAlerts = useMemo(
    () =>
      (waiterAlerts.data ?? []).filter((alert) =>
        !alert.entityId ? true : (activeOrders.data ?? []).some((order) => order.id === alert.entityId),
      ),
    [activeOrders.data, waiterAlerts.data],
  );

  const _visibleActiveOrders = useMemo(
    () =>
      (activeOrders.data ?? []).filter((order) =>
        orderScope === 'ALL' ? true : getOrderOwnerId(order) === user?.sub,
      ),
    [activeOrders.data, orderScope, user?.sub],
  );

  const selectedOrderClaimable =
    Boolean(selectedOrder) && !selectedOrder?.assignedWaiterId && selectedOrder?.createdById !== user?.sub;
  const modalOrderClaimable =
    Boolean(modalOrder) && !modalOrder?.assignedWaiterId && modalOrder?.createdById !== user?.sub;
  const _selectedOrderOwnedByAnotherWaiter =
    Boolean(selectedOrder) && !selectedOrderClaimable && getOrderOwnerId(selectedOrder!) !== user?.sub;
  const _modalOrderOwnedByAnotherWaiter =
    Boolean(modalOrder) && !modalOrderClaimable && getOrderOwnerId(modalOrder!) !== user?.sub;

  const shiftStartedLabel = useMemo(() => {
    if (!user?.lastLoginAt) {
      return 'Turno activo';
    }

    return new Date(user.lastLoginAt).toLocaleTimeString('es-CO', {
      hour: 'numeric',
      minute: '2-digit',
    });
  }, [user?.lastLoginAt]);

  const _orderTotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const modalExtraTotal = modalExtraItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const _modalProjectedTotal = Number(modalOrder?.subtotal ?? 0) + modalExtraTotal;
  const _modalHasChanges =
    modalExtraItems.length > 0 ||
    modalNotes.trim() !== (modalOrder?.notes ?? '').trim() ||
    modalOrderStatus !== toEditableOrderStatus(modalOrder?.status ?? 'OPEN');
  const selectedOrderHasChanges = selectedOrder !== null && (
    notes !== (selectedOrder.notes ?? '') ||
    cart.length !== selectedOrder.items.length ||
    cart.some((item, index) => {
      const savedItem = selectedOrder.items[index];
      return !savedItem ||
        item.productId !== savedItem.productId ||
        (item.notes ?? '') !== (savedItem.notes ?? '') ||
        item.quantity !== Number(savedItem.quantity) ||
        item.price !== Number(savedItem.unitPrice);
    })
  );
  const canServeSelectedOrder = Boolean(
    user?.sub && selectedTable && selectedOrder &&
    selectedTable.id === selectedTableId && selectedOrder.tableId === selectedTable.id &&
    selectedOrder.type === 'DINE_IN' && selectedOrder.assignedWaiterId === user.sub &&
    selectedOrder.status !== 'CANCELLED' && selectedOrder.status !== 'SERVED' && !selectedOrder.servedAt,
  );

  const leaveComposer = () => {
    setUrlSelectionEnabled(false);
    setSelectedTableId('');
    setHydratedOrderId(null);
    setHydratedOrderRevision(null);
    setDraftHydratedTableId(null);
    setCart([]);
    setCustomerName('');
    setCustomerPhone('');
    setNotes('');
    setOrderStatus('OPEN');
    
    setDrinkBrandFilter('ALL');
    setSaveRetryPending(false);
    setViewMode('home');
    router.replace('/waiter', { scroll: false });
  };

  const resetComposer = () => {
    leaveComposer();
  };

  useEffect(() => {
    if (!composerTables.length) {
      setSelectedTableId('');
      return;
    }

    if (!tableIdFromUrl) {
      setUrlSelectionEnabled(true);
      setSelectedTableId((current) =>
        current && composerTables.some((table) => table.id === current) ? current : '',
      );
      return;
    }

    if (tableIdFromUrl && urlSelectionEnabled) {
      const target = composerTables.find((table) => table.id === tableIdFromUrl);
      if (target) {
        setSelectedTableId(target.id);
        setViewMode('compose');
        return;
      }
    }

    setSelectedTableId((current) =>
      current && composerTables.some((table) => table.id === current) ? current : '',
    );
  }, [composerTables, tableIdFromUrl, urlSelectionEnabled]);

  useEffect(() => {
    if (!selectedTableId) {
      setCart([]);
      setCustomerName('');
      setCustomerPhone('');
      setNotes('');
      setOrderStatus('OPEN');
      setHydratedOrderId(null);
      setHydratedOrderRevision(null);
      setDraftHydratedTableId(null);
      return;
    }

    if (!workspaceReady || !user?.sub) return;
    if (draftHydratedTableId === workspaceKey && hydratedOrderId === (selectedOrder?.id ?? null)) return;
    // A workspace is identified by actor, cash session and table, not by the
    // previously rendered cart. Unknown legacy drafts remain stored, not applied.
    const draft = readWaiterDraft(user.sub, selectedTableId, currentCash.data?.id ?? null,
      selectedOrder?.id ?? null, selectedOrder?.revision ?? null);
    if (selectedOrder) {
      setCart(
        draft?.cart ?? selectedOrder.items.map((item) => ({
          productId: item.productId,
          name: item.product.name,
          code: item.product.code,
          categoryName: item.product.category.name,
          kind: item.product.kind,
          price: Number(item.unitPrice),
          stock: Number(item.product.currentStock),
          quantity: Number(item.quantity),
          notes: item.notes ?? null,
        })),
      );
      setCustomerName(draft?.customerName ?? selectedOrder.customerName ?? '');
      setCustomerPhone(draft?.customerPhone ?? selectedOrder.customerPhone ?? '');
      setNotes(draft?.notes ?? selectedOrder.notes ?? '');
      setOrderStatus(draft?.orderStatus ?? toEditableOrderStatus(selectedOrder.status));
      setHydratedOrderId(selectedOrder.id);
      setHydratedOrderRevision(selectedOrder.revision);
    } else {
      setCart(draft?.cart ?? []);
      setCustomerName(draft?.customerName ?? '');
      setCustomerPhone(draft?.customerPhone ?? '');
      setNotes(draft?.notes ?? '');
      setOrderStatus(draft?.orderStatus ?? 'OPEN');
      setHydratedOrderId(null);
      setHydratedOrderRevision(null);
    }
    setDraftHydratedTableId(workspaceKey);
  }, [selectedOrder, selectedTableId, hydratedOrderId, draftHydratedTableId, workspaceReady, workspaceKey, currentCash.data?.id, user?.sub]);

  useEffect(() => {
    const currentModalOrder = modalOrderRef.current;
    if (!currentModalOrder) {
      return;
    }

    setModalOrderStatus(toEditableOrderStatus(currentModalOrder.status));
    setModalOrderRevision(currentModalOrder.revision);
    setModalNotes(currentModalOrder.notes ?? '');
    setModalExtraItems([]);
    setModalDrinkBrandFilter('ALL');
    setModalRetryPending(false);
  }, [modalOrder?.id]);

  useEffect(
    () =>
      subscribeOperationalStream(
        async (event) => {
          const shouldRefreshOrders =
            event.type === 'operational.refresh' ||
            (event.type === 'order.updated' && event.orderType !== 'DELIVERY') ||
            (event.type === 'order.updated' && !event.orderType) ||
            event.type === 'delivery.workflow.updated';
          const shouldRefreshTables =
            event.type === 'operational.refresh' ||
            (event.type === 'order.updated' && event.orderType !== 'DELIVERY');
          const shouldRefreshAlerts =
            event.type === 'operational.refresh' ||
            event.type === 'operational.alert.updated' ||
            (event.type === 'order.updated' && event.orderType !== 'DELIVERY');

          await Promise.all([
            shouldRefreshTables
              ? queryClient.refetchQueries({ queryKey: ['tables', 'waiter'], type: 'active' })
              : Promise.resolve(),
            shouldRefreshOrders
              ? queryClient.refetchQueries({ queryKey: ['orders-active', 'waiter'], type: 'active' })
              : Promise.resolve(),
            shouldRefreshAlerts
              ? queryClient.refetchQueries({ queryKey: ['operational-alerts', 'waiter'], type: 'active' })
              : Promise.resolve(),
          ]);
        },
        setStreamStatus,
      ),
    [queryClient],
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!user?.sub) {
      return;
    }

    const prefs = readStoredJson<{ orderScope?: WaiterOrderScope; tableScope?: WaiterTableScope }>(
      getWaiterViewPrefsKey(user.sub),
      {},
    );

    if (prefs.orderScope) {
      setOrderScope(prefs.orderScope);
    }

    if (prefs.tableScope) {
      setTableScope(prefs.tableScope);
    }
  }, [user?.sub]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const refreshWaiterData = () => {
      void queryClient.refetchQueries({ queryKey: ['tables', 'waiter'], type: 'active' });
      void queryClient.refetchQueries({ queryKey: ['orders-active', 'waiter'], type: 'active' });
      void queryClient.refetchQueries({ queryKey: ['operational-alerts', 'waiter'], type: 'active' });
      void queryClient.refetchQueries({ queryKey: ['cash-current'], type: 'active' });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshWaiterData();
      }
    };

    const handleReconnect = () => {
      refreshWaiterData();
    };

    window.addEventListener('focus', refreshWaiterData);
    window.addEventListener('online', handleReconnect);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('focus', refreshWaiterData);
      window.removeEventListener('online', handleReconnect);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [queryClient]);

  useEffect(() => {
    if (currentCash.data) {
      hadOpenCashRef.current = true;
      return;
    }

    if (!currentCash.isSuccess || !currentCash.isFetchedAfterMount || !hadOpenCashRef.current || !isOnline) {
      return;
    }

    hadOpenCashRef.current = false;
    expireCurrentSession('cash_closed');
    router.replace('/waiter/login');
  }, [currentCash.data, currentCash.isSuccess, currentCash.isFetchedAfterMount, isOnline, router]);

  useEffect(() => {
    if (!selectedTableId || viewMode !== 'compose' || !composerWorkspaceReady) {
      return;
    }

    if (!user?.sub) {
      return;
    }

    writeWaiterDraft(user.sub, selectedTableId, {
      cart,
      customerName,
      customerPhone,
      notes,
      orderStatus,
      updatedAt: new Date().toISOString(),
    }, currentCash.data?.id ?? null, hydratedOrderId, hydratedOrderRevision);
  }, [cart, customerName, customerPhone, notes, orderStatus, selectedTableId, user?.sub, viewMode,
    composerWorkspaceReady, currentCash.data?.id, hydratedOrderId, hydratedOrderRevision]);

  useEffect(() => {
    if (!activeOrderModalId) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setActiveOrderModalId(null);
      }
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeOrderModalId]);

  const openComposer = (tableId: string, existingOrderId?: string) => {
    const access = tableAccessRef.current;
    if (!access.ready || !canAccessWaiterTable(access.tables?.find(table => table.id === tableId),
      access.orders ?? [], access.actorId, existingOrderId ?? null)) {
      toast.error('La mesa esta reservada o no esta disponible para abrir una comanda.');
      return;
    }
    const activeOrder = tableOrderMap.get(tableId) ?? null;
    if (activeOrder && getOrderOwnerId(activeOrder) !== user?.sub) {
      toast.warning(`Esta mesa ya la atiende ${getOrderOwnerName(activeOrder)}. La verás en modo protegido.`);
    }

    setUrlSelectionEnabled(true);
    setComposeCategory('Combos');
    setComposeSearch('');
    setCart([]);
    setCustomerName('');
    setCustomerPhone('');
    setNotes('');
    setOrderStatus('OPEN');
    setHydratedOrderId(null);
    setHydratedOrderRevision(null);
    setSaveFeedback(null);
    setSelectedTableId(tableId);
    setDraftHydratedTableId(null);
    setSaveRetryPending(false);
    setViewMode('compose');
    router.replace(`/waiter?tableId=${tableId}`, { scroll: false });
  };

  const addCartItem = (
    current: CartItem[],
    product: Product,
    onErrorMessage: string,
  ) => {
    const existingIndex = current.findIndex((item) => item.productId === product.id && !item.notes);
    const existing = current[existingIndex];

    if (existing) {
      if (existing.kind === 'DIRECT_STOCK' && product.trackStock !== false && existing.quantity >= Number(product.currentStock)) {
        toast.error(onErrorMessage);
        return current;
      }

      return current.map((item, index) =>
        index === existingIndex ? { ...item, quantity: item.quantity + 1,
          trackStock: product.trackStock, stock: Number(product.currentStock) } : item,
      );
    }

    if (product.kind === 'DIRECT_STOCK' && product.trackStock !== false && Number(product.currentStock) <= 0) {
      toast.error(`No hay stock disponible para ${product.name}`);
      return current;
    }

    return [
      ...current,
      {
        productId: product.id,
        name: product.name,
        code: product.code,
        categoryName: product.category.name,
        kind: product.kind,
        price: Number(product.salePrice),
        stock: Number(product.currentStock),
        trackStock: product.trackStock,
        quantity: 1,
        notes: null,
      },
    ];
  };

  const _addToCart = (product: Product) => {
    if (!selectedTableId) {
      toast.error('Selecciona una mesa antes de cargar productos.');
      return;
    }

    setCart((current) => addCartItem(current, product, `Stock insuficiente para ${product.name}`));
  };

  const _addToModalOrder = (product: Product) => {
    if (!modalOrder) {
      toast.error('Abre una comanda para adicionar productos.');
      return;
    }

    setModalExtraItems((current) => addCartItem(current, product, `Stock insuficiente para ${product.name}`));
  };

  const updateQuantity = (lineIndex: number, nextQuantity: number) => {
    setCart((current) =>
      current
        .map((item, index) => {
          if (index !== lineIndex) {
            return item;
          }

          if (nextQuantity <= 0) {
            return null;
          }

          if (item.kind === 'DIRECT_STOCK' && nextQuantity > item.quantity) {
            const live = activeProducts.find(product => product.id === item.productId);
            if ((live?.trackStock ?? item.trackStock) !== false && nextQuantity > Number(live?.currentStock ?? item.stock)) {
              toast.error(`Stock insuficiente para ${item.name}`);
              return item;
            }
          }

          return { ...item, quantity: nextQuantity };
        })
        .filter((item): item is CartItem => item !== null),
    );
  };

  const _updateModalQuantity = (productId: string, nextQuantity: number) => {
    setModalExtraItems((current) =>
      current
        .map((item) => {
          if (item.productId !== productId) {
            return item;
          }

          if (nextQuantity <= 0) {
            return null;
          }

          if (item.kind === 'DIRECT_STOCK' && nextQuantity > item.quantity) {
            const live = activeProducts.find(product => product.id === item.productId);
            if ((live?.trackStock ?? item.trackStock) !== false && nextQuantity > Number(live?.currentStock ?? item.stock)) {
              toast.error(`Stock insuficiente para ${item.name}`);
              return item;
            }
          }

          return { ...item, quantity: nextQuantity };
        })
        .filter((item): item is CartItem => item !== null),
    );
  };

  const invalidateOperationalQueries = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['tables'] }),
      queryClient.invalidateQueries({ queryKey: ['tables', 'waiter'] }),
      queryClient.invalidateQueries({ queryKey: ['orders-active'] }),
      queryClient.invalidateQueries({ queryKey: ['orders-active', 'waiter'] }),
      queryClient.invalidateQueries({ queryKey: ['operational-alerts', 'waiter'] }),
      queryClient.invalidateQueries({ queryKey: ['reports-operational'] }),
      queryClient.invalidateQueries({ queryKey: ['sale-counters'] }),
      queryClient.invalidateQueries({ queryKey: ['cash-current'] }),
      queryClient.invalidateQueries({ queryKey: ['current-cash'] }),
      queryClient.invalidateQueries({ queryKey: ['daily-report'] }),
    ]);
  }, [queryClient]);

  const refreshOutboxCount = useCallback(() => {
    if (!user?.sub) {
      setPendingQueueCount(0);
      return;
    }

    const operations = readWaiterOutbox(user.sub);
    setPendingQueueCount(operations.length);
    setPendingReviewCount(operations.filter(operation => {
      if (operation.reviewRequired || operation.attemptCount >= 3) return true;
      try { assertWaiterOperationContext(operation, user.sub, currentCash.data?.id ?? null); return false; }
      catch { return true; }
    }).length);
  }, [user?.sub, currentCash.data?.id]);

  const queueWaiterOperation = useCallback(
    (operation: WaiterOutboxOperation) => {
      if (!user?.sub) {
        return;
      }

      const current = readWaiterOutbox(user.sub);
      writeWaiterOutbox(user.sub, [...current, operation]);
      refreshOutboxCount();
    },
    [refreshOutboxCount, user?.sub],
  );

  const updateQueuedOperation = useCallback(
    (operationId: string, updater: (operation: WaiterOutboxOperation) => WaiterOutboxOperation) => {
      if (!user?.sub) {
        return;
      }

      const current = readWaiterOutbox(user.sub);
      writeWaiterOutbox(
        user.sub,
        current.map((operation) => (operation.id === operationId ? updater(operation) : operation)),
      );
      refreshOutboxCount();
    },
    [refreshOutboxCount, user?.sub],
  );

  const removeQueuedOperation = useCallback(
    (operationId: string) => {
      if (!user?.sub) {
        return;
      }

      const current = readWaiterOutbox(user.sub);
      writeWaiterOutbox(
        user.sub,
        current.filter((operation) => operation.id !== operationId),
      );
      refreshOutboxCount();
    },
    [refreshOutboxCount, user?.sub],
  );

  useEffect(() => {
    if (!user?.sub) {
      return;
    }

    writeStoredJson(getWaiterViewPrefsKey(user.sub), { orderScope, tableScope });
  }, [orderScope, tableScope, user?.sub]);

  useEffect(() => {
    if (!user?.sub || !tables.data) {
      return;
    }

    writeStoredJson(getWaiterTablesCacheKey(user.sub), tables.data);
  }, [tables.data, user?.sub]);

  useEffect(() => {
    if (!user?.sub || !activeOrders.data) {
      return;
    }

    writeStoredJson(getWaiterActiveOrdersCacheKey(user.sub), activeOrders.data);
  }, [activeOrders.data, user?.sub]);

  useEffect(() => {
    if (!user?.sub || !waiterAlerts.data) {
      return;
    }

    writeStoredJson(getWaiterAlertsCacheKey(user.sub), waiterAlerts.data);
  }, [user?.sub, waiterAlerts.data]);

  const sendQueuedOperation = useCallback(
    async (operation: WaiterOutboxOperation) => {
      assertWaiterOperationContext(operation, user?.sub, currentCash.data?.id ?? null);
      assertWaiterTableAccess(tableAccessRef.current, operation.tableId, operation.orderId ?? null);
      if (operation.orderId && (!Number.isInteger(operation.expectedRevision) ||
        operation.expectedRevision === undefined || operation.expectedRevision < 0)) {
        throw new Error('Recarga la comanda antes de guardar: falta su revision original.');
      }
      return apiFetch<ActiveOrder>('/orders/waiter-sync', {
        method: 'POST',
        body: JSON.stringify({
          tableId: operation.tableId,
          expectedCashSessionId: operation.cashSessionId,
          orderId: operation.orderId ?? undefined,
          customerName: operation.customerName || undefined,
          customerPhone: operation.customerPhone || undefined,
          notes: operation.notes || undefined,
          status: operation.orderStatus,
          expectedRevision: operation.expectedRevision,
          items: operation.items.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            notes: item.notes ?? undefined,
          })),
          clientMutationId: operation.id,
          takeOwnership: operation.takeOwnership === true,
        }),
      });
    },
    [user?.sub, currentCash.data?.id],
  );

  const flushQueuedOperations = useCallback(async () => {
    if (!user?.sub || !isOnline || !currentCash.data?.id || flushingQueueRef.current) {
      return;
    }

    const queue = readWaiterOutbox(user.sub).filter(operation => {
      if (operation.reviewRequired || operation.attemptCount >= 3) return false;
      try { assertWaiterOperationContext(operation, user.sub, currentCash.data?.id ?? null); return true; }
      catch { return false; }
    });
    if (!queue.length) {
      refreshOutboxCount();
      return;
    }

    flushingQueueRef.current = true;
    setIsFlushingQueue(true);

    try {
      for (const operation of queue) {
        try {
          await sendQueuedOperation(operation);
          removeQueuedOperation(operation.id);
          clearSentWaiterDraft(operation);
          setSaveRetryPending(false);
          setModalRetryPending(false);
          await invalidateOperationalQueries();
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'No pudimos enviar la cola pendiente.';
          updateQueuedOperation(operation.id, (current) => ({
            ...current,
            attemptCount: current.attemptCount + 1,
            lastError: message,
            reviewRequired: error instanceof ApiError && error.status !== 0,
          }));

          if (error instanceof ApiError && error.status === 0) {
            break;
          }

          toast.error(message);
          break;
        }
      }
    } finally {
      flushingQueueRef.current = false;
      setIsFlushingQueue(false);
      refreshOutboxCount();
    }
  }, [invalidateOperationalQueries, isOnline, refreshOutboxCount, removeQueuedOperation, sendQueuedOperation, updateQueuedOperation, user?.sub, currentCash.data?.id]);

  useEffect(() => {
    refreshOutboxCount();
  }, [refreshOutboxCount]);

  useEffect(() => {
    if (!isOnline) {
      return;
    }

    void flushQueuedOperations();
  }, [flushQueuedOperations, isOnline, pendingQueueCount]);

  const _issues = [
    !currentCash.isLoading && !currentCash.data ? 'Abre caja antes de registrar pedidos.' : null,
    !selectedTableId ? 'Selecciona una mesa.' : null,
    !cart.length ? 'Agrega al menos un producto.' : null,
  ].filter(Boolean) as string[];

  const saveOrder = useMutation({
    // A manual save must either reach the server or enter our durable outbox.
    // Do not let the query library pause it before that decision is made.
    networkMode: 'always',
    onMutate: () => ({ workspace: composerContextRef.current.workspace }),
    mutationFn: async () => {
      if (composerOrderIsPaid) {
        throw new Error('La comanda pagada no se puede editar. Usa SERVIDA para confirmar el servicio.');
      }

      if (!composerWorkspaceReady) {
        throw new Error('Espera a que se sincronice la mesa antes de guardar.');
      }

      if (!selectedTableId) {
        throw new Error('Selecciona una mesa antes de enviar el pedido.');
      }
      assertWaiterTableAccess(tableAccessRef.current, selectedTableId, selectedOrder?.id ?? null);

      if (!currentCash.data) {
        throw new Error('La caja debe estar abierta antes de tomar pedidos.');
      }

      if (selectedOrder && (hydratedOrderId !== selectedOrder.id || hydratedOrderRevision === null ||
        !Number.isInteger(hydratedOrderRevision) || hydratedOrderRevision < 0)) {
        throw new Error('Recarga la comanda antes de guardar: falta su revision original.');
      }

      const items = cart.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.price,
        notes: item.notes ?? undefined,
      }));

      const operation: WaiterOutboxOperation = {
        actorId: user?.sub,
        cashSessionId: currentCash.data.id,
        workspace: waiterWorkspaceKey(user?.sub ?? '', currentCash.data.id, selectedTableId),
        id:
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `waiter-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        orderId: selectedOrder?.id ?? null,
        tableId: selectedTableId,
        customerName,
        customerPhone,
        notes,
        orderStatus,
        expectedRevision: selectedOrder ? hydratedOrderRevision! : undefined,
        items,
        queuedAt: new Date().toISOString(),
        attemptCount: 0,
      };

      if (!isOnline) {
        queueWaiterOperation(operation);
        return { queued: true as const };
      }

      try {
        const order = await sendQueuedOperation(operation);
        return { queued: false as const, order, operation };
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          queueWaiterOperation(operation);
          return { queued: true as const };
        }

        throw error;
      }
    },
    onSuccess: async (result) => {
      if (result.queued) {
        setSaveRetryPending(true);
        toast.warning('Pedido guardado en cola. Se enviará cuando la red vuelva.');
        refreshOutboxCount();
        return;
      }

      clearSentWaiterDraft(result.operation);
      setSaveRetryPending(false);
      if (shouldCloseWaiterWorkspace(composerContextRef.current, result.operation)) {
        setSaveFeedback('saved');
        setTimeout(() => {
          if (composerContextRef.current.workspace === result.operation.workspace) setSaveFeedback(null);
        }, 4000);
        resetComposer();
      }
      toast.success(result.operation.orderId ? 'Comanda actualizada' : 'Pedido enviado a la comanda');
      await invalidateOperationalQueries();
    },
    onError: (error, _variables, context) => {
      if (context?.workspace === composerContextRef.current.workspace) {
        setSaveRetryPending(true);
        setSaveFeedback('error');
        setTimeout(() => {
          if (context.workspace === composerContextRef.current.workspace) setSaveFeedback(null);
        }, 5000);
      }
      toast.error(
        error instanceof Error
          ? error.message
          : 'No pudimos guardar el pedido. Conservamos el borrador para reintentar.',
      );
    },
  });

  const _updateExistingOrder = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (!modalOrder) {
        throw new Error('No encontramos la comanda activa.');
      }

      if (!currentCash.data) {
        throw new Error('La caja debe estar abierta antes de actualizar pedidos.');
      }

      if (modalOrderRevision === null || !Number.isInteger(modalOrderRevision) || modalOrderRevision < 0) {
        throw new Error('Recarga la comanda antes de guardar: falta su revision original.');
      }

      const merged = modalOrder.items.map((item) => ({
        productId: item.productId,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        notes: item.notes ?? undefined,
      }));

      modalExtraItems.forEach((item) => {
        const candidates = merged.filter((saved) => saved.productId === item.productId &&
          (saved.notes ?? '') === (item.notes ?? ''));
        const existing = candidates.length === 1 ? candidates[0] : undefined;
        if (existing) {
          existing.quantity += item.quantity;
          return;
        }

        merged.push({
          productId: item.productId,
          quantity: item.quantity,
          unitPrice: item.price,
          notes: item.notes ?? undefined,
        });
      });

      const operation: WaiterOutboxOperation = {
        actorId: user?.sub,
        cashSessionId: currentCash.data.id,
        workspace: waiterWorkspaceKey(user?.sub ?? '', currentCash.data.id, modalOrder.tableId ?? ''),
        id:
          typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `waiter-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        orderId: modalOrder.id,
        tableId: modalOrder.tableId ?? '',
        customerName: modalOrder.customerName ?? '',
        customerPhone: modalOrder.customerPhone ?? '',
        notes: modalNotes,
        orderStatus: modalOrderStatus,
        expectedRevision: modalOrderRevision,
        items: merged,
        queuedAt: new Date().toISOString(),
        attemptCount: 0,
      };

      if (!isOnline) {
        queueWaiterOperation(operation);
        return { queued: true as const };
      }

      try {
        const order = await sendQueuedOperation(operation);
        return { queued: false as const, order, operation };
      } catch (error) {
        if (error instanceof ApiError && error.status === 0) {
          queueWaiterOperation(operation);
          return { queued: true as const };
        }

        throw error;
      }
    },
    onSuccess: async (result) => {
      if (result.queued) {
        setModalRetryPending(true);
        toast.warning('Actualización guardada en cola. Se enviará cuando la red vuelva.');
        refreshOutboxCount();
        return;
      }

      clearSentWaiterDraft(result.operation);
      setModalRetryPending(false);
      toast.success('Comanda actualizada desde seguimiento');
      setActiveOrderModalId(null);
      setModalExtraItems([]);
      await invalidateOperationalQueries();
    },
    onError: (error) => {
      setModalRetryPending(true);
      toast.error(
        error instanceof Error
          ? error.message
          : 'No pudimos actualizar la comanda. Intenta de nuevo.',
      );
    },
  });

  const _claimSelectedOrder = useMutation({
    mutationFn: async () => {
      if (!selectedOrder) {
        throw new Error('No encontramos la comanda a reclamar.');
      }

      return apiFetch<ActiveOrder>(`/orders/${selectedOrder.id}/claim`, {
        method: 'POST',
        body: JSON.stringify({
          reason: 'Asignación directa desde panel de meseros.',
        }),
      });
    },
    onSuccess: async () => {
      toast.success('Comanda tomada a tu cargo');
      await invalidateOperationalQueries();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'No pudimos tomar la comanda.');
    },
  });

  const _claimModalOrder = useMutation({
    mutationFn: async () => {
      if (!modalOrder) {
        throw new Error('No encontramos la comanda a reclamar.');
      }

      return apiFetch<ActiveOrder>(`/orders/${modalOrder.id}/claim`, {
        method: 'POST',
        body: JSON.stringify({
          reason: 'Asignación directa desde seguimiento de meseros.',
        }),
      });
    },
    onSuccess: async () => {
      toast.success('Comanda tomada a tu cargo');
      await invalidateOperationalQueries();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'No pudimos tomar la comanda.');
    },
  });

  const _updateWaiterAlert = useMutation({
    mutationFn: ({ alertId, status }: { alertId: string; status: Exclude<WaiterAlertStatus, 'OPEN'> }) =>
      apiFetch<WaiterOperationalAlert>(`/orders/operational-alerts/${alertId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: async () => {
      await queryClient.refetchQueries({ queryKey: ['operational-alerts', 'waiter'], type: 'active' });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'No pudimos actualizar la alerta.');
    },
  });

  const _pageStatus = currentCash.data ? (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone="success">{serviceMetrics.activeOrders} comandas activas</Badge>
      <Badge tone="neutral">Turno {shiftStartedLabel}</Badge>
      {!isOnline ? <Badge tone="warning">Sin conexión</Badge> : null}
      {pendingQueueCount ? (
        <Badge tone={isFlushingQueue ? 'info' : 'warning'}>
          {isFlushingQueue ? `Sincronizando ${pendingQueueCount}` : `${pendingQueueCount} en cola`}
        </Badge>
      ) : null}
      <Badge tone={streamStatus === 'open' ? 'info' : streamStatus === 'connecting' ? 'warning' : 'neutral'}>
        {streamStatus === 'open' ? 'En vivo' : streamStatus === 'connecting' ? 'Reconectando' : 'Sin canal'}
      </Badge>
    </div>
  ) : (
    <Badge tone="warning">Caja pendiente</Badge>
  );

  if (takeawayOpen && user?.sub) return <WaiterTakeawayComposer key={user.sub} actorId={user.sub}
    cashSessionId={currentCash.data?.id ?? null} products={activeProducts} catalogReady={products.isSuccess}
    onClose={() => setTakeawayOpen(false)} onSaved={invalidateOperationalQueries} />;

  return (
    <div
      className="space-y-4 p-3.5 sm:space-y-5 sm:p-5 lg:p-6"
      style={{ paddingBottom: viewMode === 'compose' ? 'max(5.75rem, calc(env(safe-area-inset-bottom) + 5rem))' : 'max(1rem, env(safe-area-inset-bottom))' }}
    >
      {pendingReviewCount > 0 ? <WaiterCompactBanner tone="warning" title={`${pendingReviewCount} pendientes de revision`}
        description="Se conservaron pendientes de otra caja o sin contexto verificable. No se reenviaron automaticamente." /> : null}
      {viewMode === 'home' ? (
        <>
          <div className="role-sticky-header -mx-3.5 -mt-3.5 sm:-mx-5 sm:-mt-5 lg:-mx-6 lg:-mt-6 mb-4 rounded-b-2xl bg-black px-4 py-4 sm:px-5 lg:px-6">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-4">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <Image src="/brand/sidebar-logo.png" alt="2X1" width={32} height={32} className="h-8 w-8 shrink-0 rounded-lg object-contain opacity-90" />
                <div className="min-w-0">
                  <h1 className="break-words text-[1.1rem] font-extrabold leading-tight text-white [overflow-wrap:anywhere]">{user?.fullName ?? 'Mesero'}</h1>
                  <p className="text-[10px] text-stone-400">Turno {shiftStartedLabel} · {serviceMetrics.free} mesas libres</p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isOnline ? <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-[9px] font-bold text-red-400">Sin red</span> : null}
                <WaiterCashState open={Boolean(currentCash.data)} />
                <button type="button" onClick={async () => { await logout(); window.location.href = '/waiter/login'; }}
                  className="ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-stone-500 hover:bg-white/10 hover:text-stone-300 transition"
                  title="Cerrar sesion">
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {!currentCash.data ? (
            <WaiterCompactBanner tone="warning" title="La caja esta cerrada" description="Abre caja para registrar pedidos." />
          ) : null}

          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-bold text-stone-500">
            <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />{serviceMetrics.free} libres</span>
            <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{serviceMetrics.inService} en servicio</span>
            <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-brand-500" />{serviceMetrics.myTables} mias</span>
          </div>

<section aria-label="Mostrador" className="mb-3">
            <button type="button" data-testid="waiter-open-takeaway" onClick={() => setTakeawayOpen(true)}
              className="flex min-h-[4.75rem] w-full items-center gap-3 rounded-2xl border border-brand-200 bg-white px-3.5 py-3 text-left shadow-sm transition hover:border-brand-400 hover:bg-brand-50/40 focus-visible:ring-2 focus-visible:ring-brand-400">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700"><ShoppingBag className="h-5 w-5" /></span>
              <span className="min-w-0 flex-1"><span className="block text-[14px] font-extrabold text-ink">Mostrador</span><span className="mt-0.5 block text-[11px] text-stone-500">Para llevar · Nuevo pedido sin mesa</span></span>
              <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-500 text-ink"><ChevronRight className="h-4 w-4" /></span>
            </button>
          </section>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
            {!tables.isLoading && !visibleTables.length ? (
              <div className="col-span-full rounded-2xl border border-dashed border-stone-200 bg-white p-5 text-center">
                <p className="text-[14px] font-extrabold text-ink">No tienes mesas asignadas</p>
                <p className="mt-1 text-[12px] text-stone-500">Consulta con el administrador.</p>
              </div>
            ) : null}

            {visibleTables.map((table) => {
              const activeOrder = tableOrderMap.get(table.id) ?? null;
              const tableStatus = getTableStatusMeta(activeOrder);
              return (
                <button key={table.id} type="button" disabled={!tableAccessReady} onClick={() => openComposer(table.id)}
                  data-testid={`waiter-table-${table.label.toLowerCase().replace(/\s+/g, '-')}`}
                  className={`group relative flex min-h-[7rem] min-w-0 flex-col overflow-hidden rounded-2xl border text-left transition-all ${table.id === selectedTableId ? 'border-brand-300 bg-brand-50/40 ring-1 ring-brand-200 shadow-sm' : 'border-stone-200 bg-white hover:border-stone-300 hover:shadow-sm'}`}>
                  <div className="h-1 w-full shrink-0" style={{ backgroundColor: activeOrder ? (table.group?.color ?? '#e7e5e4') : 'transparent' }} />
                  <div className="grid min-w-0 flex-1 grid-rows-[auto_auto_minmax(1.25rem,auto)] place-items-center content-center gap-1.5 px-2 py-3 text-center sm:px-3">
                    <p className="max-w-full break-words text-[1.1rem] font-black leading-tight text-ink [overflow-wrap:anywhere] sm:text-[1.4rem]">{table.label}</p>
                    <span className={`inline-block max-w-full rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.08em] ${activeOrder ? (tableStatus.tone === 'info' ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-700') : 'bg-emerald-100 text-emerald-700'}`}>
                      {activeOrder ? 'Con servicio' : 'Libre'}
                    </span>
                    {activeOrder ? (
                      <p className="max-w-full text-[13px] font-extrabold leading-snug text-ink tabular-nums sm:text-[16px]">{formatCurrency(activeOrder.subtotal).replace('\u00a0', ' ')}</p>
                    ) : <span aria-hidden="true" className="min-h-5" />}
                  </div>
                </button>
              );
            })}
          </div>
          {reservedActiveOrders.length ? (
            <section aria-label="Comandas existentes en mesas reservadas" className="space-y-2">
              <h2 className="text-[13px] font-bold text-ink">Comandas existentes en mesas reservadas</h2>
              {reservedActiveOrders.map(order => (
                <Button key={order.id} type="button" disabled={!tableAccessReady} variant="secondary" className="h-auto min-h-11 whitespace-normal text-left"
                  data-testid={`waiter-reserved-order-${order.id}`} onClick={() => openComposer(order.tableId!, order.id)}>
                  {accessibleTables.find(table => table.id === order.tableId)?.label} · Comanda {order.number} · Continuar servicio existente
                </Button>
              ))}
            </section>
          ) : null}
        </>
      ) : !selectedTable ? (
        <WaiterCompactBanner tone="warning" title="Mesa no disponible" description="Las mesas reservadas no permiten abrir nuevas comandas. El registro existente se conserva."
          action={<Button type="button" onClick={leaveComposer}>Volver a mesas</Button>} />
      ) : !composerWorkspaceReady ? (
        <WaiterCompactBanner tone={tables.isError || activeOrders.isError || currentCash.isError ? 'danger' : 'info'}
          title={tables.isError || activeOrders.isError || currentCash.isError ? 'No se pudo sincronizar la mesa' : 'Cargando mesa...'}
          description="El pedido se habilita cuando se confirma la mesa y su comanda actual."
          action={<Button type="button" onClick={() => {
            void tables.refetch(); void activeOrders.refetch(); void currentCash.refetch();
          }}>Reintentar</Button>} />
      ) : (
        <>
          {/* Header premium */}
          <div className="role-sticky-header -mx-3.5 -mt-3.5 sm:-mx-5 sm:-mt-5 mb-4 rounded-t-2xl bg-black px-4 py-4 sm:px-5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <button type="button" aria-label="Volver a mesas" onClick={leaveComposer}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-stone-300 hover:bg-white/20">
                  <X className="h-4 w-4" />
                </button>
                <div className="min-w-0">
                  <h1 className="break-words text-[1.2rem] font-extrabold text-white [overflow-wrap:anywhere]">{selectedTable?.label ?? 'Mesa'}</h1>
                  <p className="break-words text-[11px] text-stone-400 [overflow-wrap:anywhere]">
                    {selectedOrder ? `Comanda ${selectedOrder.number} · ${formatCurrency(selectedOrder.subtotal)}` : 'Nueva comanda'}
                  </p>
                </div>
              </div>
              <WaiterCashState open={Boolean(currentCash.data)} />
            </div>
          </div>

          {/* Status banner si caja cerrada */}
          {!currentCash.data ? (
            <WaiterCompactBanner tone="warning" title="Caja cerrada" description="Abre caja para guardar pedidos." />
          ) : null}

          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.62fr)] lg:items-start lg:gap-5">
          <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2" data-testid="waiter-catalog">
            <p role="status" className="text-[12px] font-semibold text-stone-600" data-testid="waiter-catalog-count">
              {products.isLoading ? 'Cargando productos...' : products.isError ? 'Catalogo no disponible' : `${composeFilteredProducts.length} de ${activeProducts.length} productos activos`}
            </p>
          </div>
          {products.isError ? <WaiterCompactBanner tone="danger" title="No pudimos actualizar el catalogo" description="La conexion se reintentara automaticamente. Tu comanda y borrador se conservan." /> : null}

          <div className="space-y-2">
            <label htmlFor="waiter-product-search" className="text-[12px] font-bold text-ink">Buscar producto</label>
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
              <Input id="waiter-product-search" data-testid="waiter-product-search" type="search"
                autoComplete="off" placeholder="Nombre o codigo" className="h-11 pl-10"
                value={composeSearch} onChange={event => setComposeSearch(event.target.value)} />
            </div>
          </div>

          {/* Fixed shortcuts; Todos keeps the entire sellable catalog reachable. */}
          <div className="grid min-w-0 grid-cols-4 gap-1.5" role="group" aria-label="Categorias de productos">
            {composeCategories.map((cat) => (
              <button key={cat} type="button" onClick={() => setComposeCategory(cat)}
                aria-pressed={effectiveComposeCategory === cat}
                className="flex min-h-11 min-w-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400">
                <span className={`flex min-h-7 w-full items-center justify-center rounded-full border px-1.5 py-1 text-[11px] font-bold leading-tight transition ${
                  effectiveComposeCategory === cat ? 'border-brand-500 bg-brand-500 text-ink' : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                }`}>{cat}</span>
              </button>
            ))}
          </div>

          {composeFilteredProducts.length > 10 ? <p className="text-[11px] text-stone-500">Desplaza la lista para ver todos los productos.</p> : null}
          {/* Render every result; scrolling bounds the panel, not the catalog. */}
          {composeFilteredProducts.length > 0 ? (
            <div role="region" aria-label="Productos vendibles" tabIndex={0} data-testid="waiter-catalog-products"
              className={`${composeFilteredProducts.length > 10 ? 'max-h-[min(32rem,62dvh)] overflow-y-auto overscroll-contain rounded-xl pr-1 lg:max-h-[min(36rem,65dvh)]' : ''}`}>
              <div className="space-y-4 pr-0.5">
                {composeProductGroups.map(({ category, products: groupProducts }) => (
                  <section key={category} aria-label={category} className="min-w-0 space-y-2" data-testid={`waiter-category-${category}`}>
                    {effectiveComposeCategory === 'Todos' ? (
                      <h2 className="min-w-0 break-words text-[12px] font-bold text-stone-600">{category}</h2>
                    ) : null}
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
                      {groupProducts.map((product) => (
                        <button key={product.id} type="button"
                          data-testid={`waiter-product-${product.id}`}
                          onClick={() => setCart((c) => addCartItem(c, product, `Sin stock para ${product.name}`))}
                          disabled={products.isError || !product.isActive || (product.kind === 'DIRECT_STOCK' && product.trackStock !== false && Number(product.currentStock) <= 0)}
                          className={`flex min-h-[4.5rem] min-w-0 flex-col justify-between gap-1.5 rounded-xl border px-2.5 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 hover:border-brand-300 hover:bg-brand-50/30 disabled:opacity-40 ${cart.some(item => item.productId === product.id) ? 'border-brand-400 bg-brand-50/40' : 'border-stone-200 bg-white'}`}>
                          <p className="min-w-0 break-words text-[13px] font-extrabold leading-snug text-ink [overflow-wrap:anywhere]">{product.name}</p>
                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                            <p className="min-w-0 text-[13px] font-black leading-snug text-brand-600 tabular-nums">{formatCurrency(product.salePrice).replace('\u00a0', ' ')}</p>
                            <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500 text-[13px] font-black text-ink">+</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          ) : (
            <p className="py-8 text-center text-[12px] text-stone-500">{products.isLoading ? 'Cargando productos...' : products.isError ? 'Reintentando conexion automaticamente.' : activeProducts.length === 0 ? 'No hay productos activos disponibles.' : 'No hay productos que coincidan.'}</p>
          )}

          </div>
          <div className="min-w-0 space-y-3 lg:sticky lg:top-3">
          {/* Carrito premium */}
          {cart.length > 0 ? (
            <div className="rounded-2xl border border-brand-200 bg-brand-50/30 p-3 sm:p-4">
              <div className="mb-3 flex min-w-0 items-center justify-between gap-2">
                <div>
                  <p className="text-[13px] font-extrabold text-ink">Comanda</p>
                  <p className="text-[10px] text-stone-500">{cart.length} items · {selectedTable?.label}</p>
                </div>
                <button type="button" onClick={() => setCart([])} className="min-h-11 shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold text-red-500 hover:bg-red-50">Limpiar</button>
              </div>
              <div className="space-y-1.5">
                {cart.map((item, i) => (
                  <div key={i} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-xl bg-white px-2 py-1 shadow-sm min-[420px]:grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_auto]">
                    <div className="col-span-1 row-start-2 flex shrink-0 items-center min-[420px]:col-start-1 min-[420px]:row-start-1 lg:row-start-2">
                      <button type="button" onClick={() => updateQuantity(i, item.quantity - 1)}
                        aria-label={`Reducir ${item.name}`} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400"><span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full border border-stone-200 bg-white text-[13px] font-bold text-stone-500">-</span></button>
                      <span className="min-w-[1.25rem] text-center text-[13px] font-bold tabular-nums">{item.quantity}</span>
                      <button type="button" onClick={() => updateQuantity(i, item.quantity + 1)}
                        aria-label={`Aumentar ${item.name}`} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400"><span aria-hidden="true" className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-500 text-[13px] font-bold text-ink">+</span></button>
                    </div>
                    <span className="col-span-2 row-start-1 min-w-0 break-words text-[12px] font-bold text-ink [overflow-wrap:anywhere] min-[420px]:col-span-1 min-[420px]:col-start-2 lg:col-span-2 lg:col-start-1">{item.name}</span>
                    <span className="col-start-2 row-start-2 min-w-0 text-right text-[13px] font-extrabold text-ink tabular-nums min-[420px]:col-start-3 min-[420px]:row-start-1 lg:col-start-2 lg:row-start-2">{formatCurrency(item.price * item.quantity).replace('\u00a0', ' ')}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-brand-100 pt-3">
                <span className="text-[12px] font-extrabold uppercase tracking-[0.1em] text-stone-500">Total</span>
                <span className="min-w-0 text-right text-[1.2rem] font-black text-ink tabular-nums">
                  {formatCurrency(cart.reduce((sum, item) => sum + item.price * item.quantity, 0)).replace('\u00a0', ' ')}
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-stone-50/50 p-6 text-center">
              <p className="text-[13px] font-bold text-stone-400">Carrito vacio</p>
              <p className="mt-1 text-[11px] text-stone-400">Agrega productos desde el menu</p>
            </div>
          )}

          {/* Notas */}
          <div className="mt-4">
            <div className="flex items-center gap-1.5 mb-2 flex-wrap">
              {['Sin cebolla', 'Sin salsas', 'Bien asada', 'Para llevar'].map((n) => (
                <button key={n} type="button" onClick={() => setNotes((prev) => prev.includes(n) ? prev.replace(n, '').trim() : `${prev} ${n}`.trim())}
                  aria-pressed={notes.includes(n)} className="flex min-h-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-brand-400">
                  <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold transition ${notes.includes(n) ? 'border border-brand-500 bg-brand-500 text-ink' : 'border border-stone-200 bg-white text-stone-500 hover:bg-stone-50'}`}>{n}</span>
                </button>
              ))}
            </div>
            <div className="relative">
              <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)}
                placeholder="Instrucciones especiales..."
                className="min-h-11 w-full rounded-xl border border-stone-200 bg-white py-2.5 pl-3.5 pr-12 text-[12px] font-medium text-ink placeholder:text-stone-400 focus:border-brand-400 focus:outline-none focus:ring-1 focus:ring-brand-200" />
              {notes ? (
                <button type="button" onClick={() => setNotes('')} className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-stone-400 hover:text-stone-600">
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>

          {/* Guardar */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button type="button" disabled={!cart.length || saveOrder.isPending || !currentCash.data || composerOrderIsPaid} data-testid="waiter-save-order"
              onClick={() => {
                if (composerOrderIsPaid) { toast.error('La comanda pagada no se puede editar.'); return; }
                if (!selectedTableId) { toast.error('Selecciona una mesa'); return; }
                saveOrder.mutate();
              }}
              className="h-auto min-h-12 min-w-0 flex-1 whitespace-normal rounded-2xl px-3 py-3 text-[14px] font-extrabold shadow-md">
              {saveOrder.isPending ? 'Guardando...' : selectedOrder ? 'Actualizar comanda' : 'Guardar comanda'}
            </Button>
            {canServeSelectedOrder && selectedOrder ? (
              <ServeOrderButton
                key={selectedOrder.id}
                orderId={selectedOrder.id}
                expectedRevision={selectedOrder.revision}
                disabled={saveOrder.isPending || isFlushingQueue || !isOnline ||
                  hydratedOrderId !== selectedOrder.id || selectedOrderHasChanges}
                onServed={invalidateOperationalQueries}
                className="h-auto min-h-12 whitespace-normal rounded-2xl px-3 py-3 text-[14px] font-extrabold"
              />
            ) : null}
          </div>
          {canServeSelectedOrder && selectedOrderHasChanges ? (
            <p role="status" className="mt-2 text-[12px] font-medium text-amber-800">
              Guarda los cambios de la comanda antes de marcarla como SERVIDA.
            </p>
          ) : null}

          {/* Feedback */}
          {saveFeedback === 'saved' ? (
            <div className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] font-bold text-emerald-800 text-center" data-testid="waiter-save-success-banner">
              Comanda guardada. POS ya puede verla.
            </div>
          ) : saveFeedback === 'error' ? (
            <div className="mt-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-bold text-red-800 text-center" data-testid="waiter-save-error-banner">
              No pudimos guardar. Intenta nuevamente.
            </div>
          ) : null}
          </div>
          </div>
        </>
      )}
      {pendingPaidOrders.length > 0 ? (
        <section aria-label="Pagadas pendientes de servir" className="space-y-2">
          <h2 className="text-[13px] font-extrabold text-ink">Pagadas pendientes de servir</h2>
          {pendingPaidOrders.map((order) => (
            <div key={order.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-3">
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-extrabold text-ink">
                  Comanda {order.number} · {accessibleTables.find((table) => table.id === order.tableId)?.label}
                </p>
                <p className="mt-1 text-[11px] text-stone-500">
                  {order.items.map((item) => `${item.quantity} ${item.product.name}`).join(', ')}
                </p>
                <Badge tone="success">Pagada</Badge>
              </div>
              <ServeOrderButton
                orderId={order.id}
                expectedRevision={order.revision}
                disabled={saveOrder.isPending || isFlushingQueue || !isOnline}
                onServed={invalidateOperationalQueries}
                className="rounded-xl text-[12px] font-extrabold"
              />
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
