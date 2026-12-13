'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusBanner } from '@/components/ui/status-banner';
import { apiFetch } from '@/lib/api';
import { matchesSearch } from '@/lib/format';
import {
  buildWhatsAppUrl,
  buildReceiptIdentity,
  type ThermalReceiptData,
} from '@/lib/thermal-receipt';
import { openSaleReceiptPdf } from '@/lib/sale-receipt-preview';
import { useAuth } from '@/features/auth/auth-provider';
import { ServeOrderButton } from '@/features/kitchen/ServeOrderButton';
import { useKitchenTvQueue } from '@/features/kitchen/useKitchenTvQueue';
import { PosActiveOrdersPanel } from '@/features/pos/PosActiveOrdersPanel';
import { PosPaidOrderDetails, usePosPaidOrder } from '@/features/pos/PosPaidOrderDetails';
import { PosAutomaticNotice, PosSaleNoticeStatus } from '@/features/pos/PosAutomaticNotice';
import { PosCartPanel } from '@/features/pos/PosCartPanel';
import { PosDeliveryPanel } from '@/features/pos/PosDeliveryPanel';
import { getDeliveryAvailability, getDeliverySearchIssue } from '@/features/pos/delivery-availability';
import { PosLastReceiptPanel } from '@/features/pos/PosLastReceiptPanel';
import { PosOrderCommitActions } from '@/features/pos/PosOrderCommitActions';
import { PosOperationalMetrics } from '@/features/pos/PosOperationalMetrics';
import { PosOrderMetadataPanel } from '@/features/pos/PosOrderMetadataPanel';
import { PosOrderReadinessBanner } from '@/features/pos/PosOrderReadinessBanner';
import { PosPageHeader } from '@/features/pos/PosPageHeader';
import { PosPaymentPanel } from '@/features/pos/PosPaymentPanel';
import { PosProductBrowser } from '@/features/pos/PosProductBrowser';
import { firstStockBlocker, stockAvailabilityMessage, toAvailabilityLines, type PosAvailability } from '@/features/pos/pos-availability-rules';
import { usePosCheckoutOrchestrator } from '@/features/pos/hooks/usePosCheckoutOrchestrator';
import {
  buildPriceInput,
  buildCartFromOrder,
  createPaymentRow,
  formatPosCurrency as formatCurrency,
  getPersistedDesiredTotal,
  getPosFinancialSummary,
  getPosOrderFinancialIssue,
  getPosPaymentTotal,
  getPosProductSubtotal,
  isPosMoneyAmount,
  isPosCartSnapshotUnchanged,
  parseCurrencyInput,
  parseDesiredTotalInput,
  parsePaymentAmount,
  parseReceivedAmount,
  pinnedProductCodes,
  persistPosOrderDraft,
  rebasePosCartSnapshots,
  saleChannelLabels,
  sanitizeCurrencyInput,
} from '@/features/pos/pos.helpers';
import { deliveryQuoteNeedsRefresh, deliveryQuoteSubtotal, savedDeliveryQuote } from '@/features/pos/delivery-quote-input';
import { parsePosPendingServiceOrders } from '@/features/pos/pos-pending-service';
import type {
  ActiveOrder,
  CartItem,
  CompletedSale,
  DeliveryLocationSuggestion,
  DeliveryLocationSearchResponse,
  DeliveryPricingEstimate,
  DeliveryResolvedLocation,
  DiningTable,
  OrderStatus,
  OrderType,
  PaymentMethod,
  PaymentRow,
  PosOrderSaveState,
  Product,
  SettingRecord,
} from '@/features/pos/pos.types';

type CustomerSearchResult = {
  id: string;
  fullName: string;
  phone: string;
  defaultAddress: string | null;
};

type CurrentCashSession = {
  id: string;
};

type OperationalReport = {
  sales?: {
    bestSellers?: Array<{
      productName: string;
      quantity: number | string;
    }>;
  };
  operations?: {
    activeOrdersCount?: number;
    occupiedTablesCount?: number;
  };
};

export default function PosPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const safePathname = pathname ?? '/pos';
  const searchParams = useSearchParams();
  const tableIdFromUrl = searchParams?.get('tableId') ?? null;
  const orderIdFromUrl = searchParams?.get('orderId') ?? null;
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [selectedPaidOrderId, setSelectedPaidOrderId] = useState<string | null>(null);
  const paidSelection = usePosPaidOrder(selectedPaidOrderId);
  const serviceQueue = useKitchenTvQueue();
  const orderSaveState = useRef<PosOrderSaveState>({ order: null, pendingItems: null, busy: false });
  const [search, setSearch] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([createPaymentRow()]);
  const [deliveryReference, setDeliveryReference] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerLookupEnabled, setCustomerLookupEnabled] = useState(false);
  const [selectedTableId, setSelectedTableId] = useState('');
  const [assignedWaiterId, setAssignedWaiterId] = useState('');
  const [orderType, setOrderType] = useState<OrderType>('TAKEAWAY');
  const [orderStatus, setOrderStatus] = useState<OrderStatus>('OPEN');

  // Buscar clientes por texto libre (teléfono o nombre)
  const customerSearch = useQuery({
    queryKey: ['customers-search', customerPhone, customerName],
    queryFn: () => {
      const q = customerPhone.length >= 7 ? customerPhone : customerName.length >= 2 ? customerName : '';
      if (!q) return [];
      return apiFetch<CustomerSearchResult[]>(`/orders/customers/search?q=${encodeURIComponent(q)}`);
    },
    enabled: customerLookupEnabled && (customerPhone.length >= 7 || customerName.length >= 2),
    staleTime: 5000,
  });

  const normalizeCustomerPhone = (value: string) => {
    const digits = value.replace(/[^0-9]/g, '');
    return /^57[0-9]{10}$/.test(digits) ? digits.slice(2) : /^[0-9]{10}$/.test(digits) ? digits : null;
  };
  const exactCustomers = (customerSearch.data ?? []).filter(c => {
    const entered = normalizeCustomerPhone(customerPhone);
    return entered !== null && normalizeCustomerPhone(c.phone ?? '') === entered;
  });
  const exactCustomer = exactCustomers.length === 1 ? exactCustomers[0] : null;
  useEffect(() => {
    if (!exactCustomer) return;
    if (!customerName && exactCustomer.fullName) setCustomerName(exactCustomer.fullName);
    if (!deliveryReference && exactCustomer.defaultAddress) setDeliveryReference(exactCustomer.defaultAddress);
  }, [customerName, exactCustomer, deliveryReference]);
  const customerLookup = { data: exactCustomer, isFetched: customerSearch.isFetched };
  const [orderNotes, setOrderNotes] = useState('');
  const [lastReceipt, setLastReceipt] = useState<ThermalReceiptData | null>(null);
  const completedReceipt = !activeOrderId && !selectedPaidOrderId && cart.length === 0 ? lastReceipt : null;
  const [manualSaleTotal, setManualSaleTotal] = useState('');
  const [manualTotalEdited, setManualTotalEdited] = useState(false);
  const [reloadPending, setReloadPending] = useState(false);
  const [deliveryFee, setDeliveryFee] = useState(0);
  const [deliveryPricingEstimate, setDeliveryPricingEstimate] = useState<DeliveryPricingEstimate | null>(null);
  const deliveryPricingEstimateRef = useRef<DeliveryPricingEstimate | null>(null);
  const [deliveryZoneLabel, setDeliveryZoneLabel] = useState('');
  const [deliveryNeighborhood, setDeliveryNeighborhood] = useState('');
  const [catalogSelection, setCatalogSelection] = useState('');
  const [catalogManualFee, setCatalogManualFee] = useState('');
  const [catalogManualReason, setCatalogManualReason] = useState('');
  const [catalogDirty, setCatalogDirty] = useState(false);
  const deliveryCatalog = useQuery({
    queryKey: ['delivery-pricing-catalog'],
    queryFn: () => apiFetch<Array<{ zone: number; fee: number | null; name: string }>>('/delivery-pricing/catalog'),
    enabled: orderType === 'DELIVERY', staleTime: 60_000,
  });
  const invalidateCatalogQuote = () => {
    latestDeliveryEstimateKey.current = '';
    lastSubmittedDeliveryEstimateKey.current = '';
    setDeliveryPricingEstimate(null);
    setDeliveryFee(0);
    setDeliveryCalculationStatus('PENDING');
    setCatalogDirty(true);
  };
  const [deliveryDistanceKm, setDeliveryDistanceKm] = useState<number | null>(null);
  const [deliveryCalculationStatus, setDeliveryCalculationStatus] = useState<'PENDING' | 'CALCULATING' | 'READY' | 'ERROR'>('PENDING');
  const [deliverySearchQuery, setDeliverySearchQuery] = useState('');
  const [selectedDeliveryLocation, setSelectedDeliveryLocation] = useState<DeliveryResolvedLocation | null>(null);
  const latestDeliveryEstimateKey = useRef('');
  const latestDeliveryResolveId = useRef(0);
  const lastSubmittedDeliveryEstimateKey = useRef('');

  const products = useQuery({
    queryKey: ['products'],
    queryFn: () => apiFetch<Product[]>('/products'),
  });
  const availabilitySaleChannel = orderType === 'DELIVERY'
    ? 'DOMICILIO' : orderType === 'TAKEAWAY'
      ? 'PARA_LLEVAR' : orderType === 'DINE_IN' ? 'MESA' : 'MOSTRADOR';
  const preparedProductIds = useMemo(
    () => (products.data ?? []).filter(product => product.isActive && product.kind === 'PREPARED')
      .map(product => product.id).sort(),
    [products.data],
  );
  const preparedAvailability = useQuery({
    queryKey: ['pos-prepared-availability', availabilitySaleChannel, preparedProductIds.join('|')],
    enabled: preparedProductIds.length > 0,
    queryFn: () => apiFetch<PosAvailability[]>('/catalog/availability/individual', {
      method: 'POST',
      body: JSON.stringify({ productIds: preparedProductIds, channel: availabilitySaleChannel }),
    }),
    staleTime: 5000,
    refetchInterval: 10000,
    retry: false,
  });
  const preparedStockByProductId = useMemo(
    () => Object.fromEntries((preparedAvailability.data ?? []).map(result => [result.productId, result.available])),
    [preparedAvailability.data],
  );
  const currentCartAvailability = useQuery({
    queryKey: ['pos-cart-availability', availabilitySaleChannel, cart.map(item => [item.productId, item.quantity])],
    enabled: cart.length > 0,
    queryFn: () => apiFetch<PosAvailability[]>('/catalog/availability', {
      method: 'POST',
      body: JSON.stringify({ items: toAvailabilityLines(cart), channel: availabilitySaleChannel }),
    }),
    staleTime: 2500,
    refetchInterval: 10000,
    retry: false,
  });
  const cartStockBlocker = firstStockBlocker(currentCartAvailability.data ?? []);

  const paymentMethods = useQuery({
    queryKey: ['payment-methods'],
    queryFn: () => apiFetch<PaymentMethod[]>('/payment-methods'),
  });
  const currentCash = useQuery({
    queryKey: ['cash-current'],
    queryFn: () => apiFetch<CurrentCashSession | null>('/cash-register/current'),
  });
  const tables = useQuery({
    queryKey: ['tables'],
    queryFn: () => apiFetch<DiningTable[]>('/tables'),
    refetchInterval: 4000,
  });
  const eligibleWaiters = useQuery({
    queryKey: ['tables', selectedTableId, 'eligible-waiters'],
    queryFn: () => apiFetch<Array<{ id: string; fullName: string; accessName: string | null }>>(
      `/tables/${encodeURIComponent(selectedTableId)}/eligible-waiters`,
    ),
    enabled: orderType === 'DINE_IN' && Boolean(selectedTableId),
    refetchInterval: 10000,
  });
  useEffect(() => {
    if (orderType !== 'DINE_IN' || !selectedTableId) {
      setAssignedWaiterId('');
      return;
    }
    if (!eligibleWaiters.isSuccess) return;
    const choices = eligibleWaiters.data;
    setAssignedWaiterId((current) => {
      if (current && choices.some((entry) => entry.id === current)) return current;
      return choices.length === 1 ? choices[0]!.id : '';
    });
  }, [orderType, selectedTableId, eligibleWaiters.data, eligibleWaiters.isSuccess]);

  const activeOrders = useQuery({
    queryKey: ['orders-active'],
    queryFn: ({ signal }) => apiFetch<ActiveOrder[]>('/orders?activeOnly=true', { signal, cache: 'no-store' }),
    refetchInterval: 4000,
  });
  const canReadPendingService = Boolean(user?.sub && user.permissions?.includes('orders.read') &&
    user.roles?.some(role => ['admin', 'cashier', 'supervisor'].includes(role)));
  const paidOrderContext = useQuery({
    queryKey: ['orders-active', 'pos-pending-service', user?.sub],
    enabled: canReadPendingService,
    queryFn: async ({ signal }) => parsePosPendingServiceOrders(await apiFetch<unknown>('/orders/pos-pending-service', { signal, cache: 'no-store' })),
    refetchInterval: 4000,
    retry: false,
  });
  const orderFromUrl = useQuery({
    queryKey: ['orders', orderIdFromUrl],
    queryFn: () => apiFetch<ActiveOrder>(`/orders/${orderIdFromUrl}`),
    enabled: Boolean(orderIdFromUrl),
  });
  const operational = useQuery({
    queryKey: ['reports-operational'],
    queryFn: () => apiFetch<OperationalReport>('/reports/operational'),
  });
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<SettingRecord[]>('/settings'),
  });
  const thermalPrinter = useQuery({
    queryKey: ['thermal-printer'],
    queryFn: () => apiFetch<{ enabled: boolean; paperWidthMm: 58 | 80 }>('/settings/thermal-printer'),
    staleTime: 15000,
  });
  const deliveryLocationSearch = useQuery({
    queryKey: ['delivery-location-search', deliverySearchQuery],
    queryFn: () =>
      apiFetch<DeliveryLocationSearchResponse>('/delivery-location/search', {
        method: 'POST',
        body: JSON.stringify({
          query: deliverySearchQuery,
          city: 'Jamundí',
          state: 'Valle del Cauca',
          country: 'Colombia',
        }),
      }),
    enabled: orderType === 'DELIVERY' && deliverySearchQuery.trim().length >= 3,
    staleTime: 5 * 60 * 1000,
  });
  const resolveDeliveryLocation = useMutation({
    mutationFn: (suggestion: DeliveryLocationSuggestion) =>
      apiFetch<DeliveryResolvedLocation>('/delivery-location/resolve', {
        method: 'POST',
        body: JSON.stringify({
          provider: suggestion.provider,
          placeId: suggestion.placeId,
          fallbackText: suggestion.label,
        }),
      }),
    onMutate: () => {
      latestDeliveryEstimateKey.current = '';
      lastSubmittedDeliveryEstimateKey.current = '';
      setDeliveryPricingEstimate(null);
      setDeliveryCalculationStatus('PENDING');
      setDeliveryFee(0);
      return { reference: deliveryReference, requestId: ++latestDeliveryResolveId.current };
    },
    onSuccess: (location, _suggestion, context) => {
      if (context?.reference !== deliveryReference || context.requestId !== latestDeliveryResolveId.current) return;
      latestDeliveryEstimateKey.current = '';
      lastSubmittedDeliveryEstimateKey.current = '';
      if (location.latitude == null || location.longitude == null || location.confidence === 'LOW') {
        toast.warning(location.humanMessage ?? 'Selecciona una dirección sugerida o agrega más detalle.');
        setSelectedDeliveryLocation(null);
        void deliveryLocationSearch.refetch();
        return;
      }

      setSelectedDeliveryLocation(location);
      setDeliveryReference(location.formattedAddress ?? deliveryReference);
      setDeliveryPricingEstimate(null);
      setDeliveryCalculationStatus('PENDING');
      setDeliveryFee(0);
      setDeliveryZoneLabel('');
      setDeliveryDistanceKm(null);
      toast.success('Dirección seleccionada');
    },
    onError: (_error, _suggestion, context) => {
      if (context?.reference !== deliveryReference || context.requestId !== latestDeliveryResolveId.current) return;
      setSelectedDeliveryLocation(null);
      toast.warning('No se pudo resolver la dirección. Agrega más detalle.');
    },
  });

  const categories = useMemo(() => {
    const entries = new Map<string, string>();
    (products.data ?? []).forEach((product) => {
      entries.set(product.category.id, product.category.name);
    });
    return Array.from(entries, ([id, name]) => ({ id, name }));
  }, [products.data]);

  const receiptSettings = useMemo(() => {
    const settingsMap = new Map((settings.data ?? []).map((item) => [item.key, item.value]));
    const profile = settingsMap.get('business.profile') ?? {};
    const posDefaults = settingsMap.get('pos.defaults') ?? {};

    const businessName =
      typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : '2x1 Burger Co';
    const address = typeof profile.address === 'string' ? profile.address.trim() : '';
    const phone = typeof profile.phone === 'string' ? profile.phone.trim() : '';
    const receiptFooter = typeof posDefaults.receiptFooter === 'string' ? posDefaults.receiptFooter.trim() : '';

    return {
      businessName,
      address,
      phone,
      receiptFooter,
      whatsappUrl: buildWhatsAppUrl(phone),
    };
  }, [settings.data]);

  useEffect(() => {
    if (orderType !== 'DELIVERY') {
      setDeliverySearchQuery('');
      return;
    }

    const query = deliveryReference.trim();
    if (query.length < 3) {
      setDeliverySearchQuery('');
      return;
    }

    const timeout = window.setTimeout(() => {
      setDeliverySearchQuery(query);
    }, 650);
    return () => window.clearTimeout(timeout);
  }, [orderType, deliveryReference]);

  const bestSellerScores = useMemo(() => {
    const scores = new Map<string, number>();

    (operational.data?.sales?.bestSellers ?? []).forEach((item, index) => {
      const score = Number(item.quantity ?? 0) * 1000 - index;
      if (item.productName) {
        scores.set(item.productName, score);
      }
    });

    return scores;
  }, [operational.data]);

  const filteredProducts = useMemo(
    () =>
      Array.from(
        new Map(
          (products.data ?? [])
            .filter((product) => {
              if (!product.isActive) {
                return false;
              }
              const matchesCategory =
                categoryFilter === 'ALL' ? true : product.category.id === categoryFilter;
              return (
                matchesCategory &&
                matchesSearch([product.name, product.code, product.category.name], search)
              );
            })
            .map((product) => [product.code, product] as const),
        ).values(),
      )
        .sort((left, right) => {
          const leftPinnedIndex = pinnedProductCodes.indexOf(left.code as (typeof pinnedProductCodes)[number]);
          const rightPinnedIndex = pinnedProductCodes.indexOf(right.code as (typeof pinnedProductCodes)[number]);
          const leftIsPinned = leftPinnedIndex !== -1;
          const rightIsPinned = rightPinnedIndex !== -1;

          if (leftIsPinned || rightIsPinned) {
            if (leftIsPinned && rightIsPinned) {
              return leftPinnedIndex - rightPinnedIndex;
            }

            return leftIsPinned ? -1 : 1;
          }

          const leftBestSellerScore = bestSellerScores.get(left.name) ?? -1;
          const rightBestSellerScore = bestSellerScores.get(right.name) ?? -1;

          if (leftBestSellerScore !== rightBestSellerScore) {
            return rightBestSellerScore - leftBestSellerScore;
          }

          return left.name.localeCompare(right.name, 'es-CO');
        }),
    [products.data, categoryFilter, search, bestSellerScores],
  );

  const productSaleSubtotal = getPosProductSubtotal(cart);
  const deliveryFeeValue =
    orderType === 'DELIVERY'
      ? Number(deliveryFee || 0) > 0
        ? Number(deliveryFee)
        : 0
      : 0;
  const deliveryZoneValue = orderType === 'DELIVERY' ? deliveryZoneLabel || 'Pendiente de cálculo' : '';
  const deliveryStatus = deliveryPricingEstimate?.pricingStatus ?? 'PENDING';
  const deliveryAvailability = getDeliveryAvailability(deliveryPricingEstimate);
  const deliveryCanCheckout = orderType !== 'DELIVERY' || (deliveryAvailability.quoteAvailable && deliveryCalculationStatus !== 'CALCULATING');
  const deliveryIsCalculating = deliveryCalculationStatus === 'CALCULATING';
  const deliveryWarnings = deliveryPricingEstimate?.warnings ?? [];
  const CODE_PATTERN =
    /\b(?:EXTERNAL_PROVIDERS_DISABLED|DESTINATION_MISSING|DESTINATION_COORDINATES_MISSING|GEOCODING_UNAVAILABLE|GEOCODING_NOT_FOUND|GEOCODING_AMBIGUOUS|ORIGIN_COORDINATES_MISSING|LOCAL_ZONE_AMBIGUOUS|PROVIDER_UNAVAILABLE|PROVIDER_API_KEY_MISSING|NEEDS_ADDRESS_CORRECTION|ERROR_RETRYABLE|OUT_OF_COVERAGE|ROUTING_UNAVAILABLE|LOW_CONFIDENCE_ROUTE|[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+)\b/g;
  const deliveryCodeMessage = (message: string | null | undefined) => {
    const value = (message ?? '').trim();
    const upperValue = value.toUpperCase();
    const lowerValue = value.toLowerCase();
    if (
      upperValue.includes('DESTINATION_MISSING') ||
      upperValue.includes('DESTINATION_COORDINATES_MISSING') ||
      upperValue.includes('GEOCODING_NOT_FOUND') ||
      lowerValue.includes('coordenadas') ||
      lowerValue.includes('geocoding')
    ) {
      return 'No se pudo ubicar la dirección. Agrega más detalle.';
    }
    if (upperValue.includes('LOCAL_ZONE_AMBIGUOUS') || upperValue.includes('NEEDS_ADDRESS_CORRECTION')) {
      return 'Agrega ciudad, barrio o punto de referencia.';
    }
    if (upperValue.includes('PROVIDER') || upperValue.includes('UNAVAILABLE')) {
      return 'No se pudo calcular en este momento. Intenta de nuevo.';
    }
    if (upperValue.includes('OUT_OF_COVERAGE')) {
      return 'La dirección está fuera de cobertura.';
    }
    return null;
  };
  const cleanDeliveryMessage = (message: string | null | undefined, fallback: string, maxLength = 90) => {
    const mappedMessage = deliveryCodeMessage(message);
    if (mappedMessage) {
      return mappedMessage.slice(0, maxLength);
    }
    const firstSentence = (message ?? '')
      .replace(CODE_PATTERN, '')
      .replace(/^[:\s]+/, '')
      .split('.')[0] ?? '';
    const cleanMessage = firstSentence.trim().slice(0, maxLength);
    return cleanMessage || fallback;
  };
  const deliveryPrimaryWarning = (() => {
    if (deliveryAvailability.kind === 'SETUP_REQUIRED' || deliveryAvailability.kind === 'PROVIDER_UNAVAILABLE') return deliveryAvailability.actionLabel;
    if (
      deliveryStatus === 'AUTO_PRICED' &&
      deliveryCanCheckout &&
      (deliveryPricingEstimate?.weatherImpact?.surcharge ?? deliveryPricingEstimate?.weather?.surcharge ?? 0) > 0
    ) {
      return 'Incluye recargo por lluvia';
    }
    if (deliveryAvailability.quoteAvailable) {
      if (deliveryWarnings.includes('WEATHER_UNAVAILABLE')) return 'Clima no disponible; tarifa calculada sin verificación meteorológica.';
      if (deliveryWarnings.some((warning) => warning !== 'EXTERNAL_PROVIDERS_DISABLED')) return 'Tarifa calculada; hay advertencias de servicios auxiliares.';
      return null;
    }
    const warning =
      deliveryWarnings.find((value) => value === 'LOCAL_ZONE_AMBIGUOUS') ??
      deliveryWarnings.find((value) => value.includes('DESTINATION') || value.includes('GEOCODING')) ??
      deliveryWarnings.find((value) => value.includes('PROVIDER') || value.includes('UNAVAILABLE')) ??
      deliveryWarnings[0] ??
      null;
    return warning ? cleanDeliveryMessage(warning, 'Revisa la dirección.', 70) : null;
  })();

  const deliveryVisualState = (() => {
    if (deliveryIsCalculating) {
      return {
        label: 'Calculando',
        message: 'Calculando domicilio desde el sistema.',
        title: 'Calculando domicilio desde backend.',
        description: 'Estamos validando dirección, zona, ruta y reglas del negocio.',
        toneClass: 'border-sky-300 bg-sky-50/80',
        badgeClass: 'bg-sky-600 text-white',
        statusLabel: 'CALCULANDO',
      };
    }

    if (!deliveryPricingEstimate) {
      return {
        label: 'Pendiente',
        message: 'Completa la direccion y estima.',
        toneClass: 'border-stone-200 bg-white',
        badgeClass: 'bg-stone-600 text-white',
        statusLabel: 'PENDIENTE',
      };
    }

    if (deliveryStatus === 'LOCAL_FREE' && deliveryAvailability.quoteAvailable) {
      return {
        label: 'Gratis',
        message: 'Zona local sin costo.',
        toneClass: 'border-emerald-300 bg-emerald-50/80',
        badgeClass: 'bg-emerald-600 text-white',
        statusLabel: 'GRATIS',
      };
    }

    if (deliveryStatus === 'AUTO_PRICED' && deliveryAvailability.quoteAvailable) {
      return {
        label: 'Calculada',
        message: 'Tarifa calculada.',
        toneClass: 'border-sky-300 bg-sky-50/80',
        badgeClass: 'bg-sky-600 text-white',
        statusLabel: 'CALCULADA',
      };
    }

    if (deliveryStatus === 'OUT_OF_COVERAGE') {
      return {
        label: 'Sin cobertura',
        message: 'Fuera de cobertura automatica.',
        toneClass: 'border-red-300 bg-red-50/80',
        badgeClass: 'bg-red-600 text-white',
        statusLabel: 'SIN COBERTURA',
      };
    }

    if (deliveryAvailability.kind === 'ADDRESS_REQUIRED') {
      return {
        label: 'Corregir',
        message: 'Corrige la direccion con mas detalle.',
        toneClass: 'border-orange-300 bg-orange-50/80',
        badgeClass: 'bg-orange-600 text-white',
        statusLabel: 'CORREGIR',
      };
    }

    if (deliveryAvailability.kind === 'SETUP_REQUIRED' || deliveryAvailability.kind === 'PROVIDER_UNAVAILABLE') {
      return {
        label: deliveryAvailability.label,
        message: deliveryAvailability.humanMessage,
        toneClass: 'border-red-200 bg-red-50/80',
        badgeClass: 'bg-red-500 text-white',
        statusLabel: deliveryAvailability.kind === 'SETUP_REQUIRED' ? 'CONFIGURACION PENDIENTE' : 'NO DISPONIBLE',
      };
    }

    return {
      label: 'Reintentar',
      message: 'Intenta calcular nuevamente.',
      toneClass: 'border-amber-200 bg-amber-50/80',
      badgeClass: 'bg-amber-600 text-white',
      statusLabel: 'REINTENTAR',
    };
  })();
  const deliveryShouldShowFee =
    orderType === 'DELIVERY' && deliveryAvailability.quoteAvailable;
  const deliveryFinalFeeLabel = deliveryShouldShowFee
    ? formatCurrency(deliveryStatus === 'LOCAL_FREE' ? 0 : deliveryFeeValue)
    : '—';
  const deliveryMetricsAllowed = deliveryAvailability.quoteAvailable;
  const deliveryDistanceLabel = deliveryMetricsAllowed && deliveryDistanceKm != null ? deliveryDistanceKm.toFixed(1) : '—';
  const deliveryEtaLabel =
    deliveryMetricsAllowed && deliveryPricingEstimate?.durationMinutes != null
      ? String(Math.round(deliveryPricingEstimate.durationMinutes))
      : '—';
  const deliveryZoneDisplay = deliveryMetricsAllowed ? deliveryZoneValue || '—' : 'Revisar';
  let desiredTotal: number | null = null;
  let manualTotalIssue: string | null = null;
  try {
    desiredTotal = parseDesiredTotalInput(manualSaleTotal);
  } catch (error) {
    manualTotalIssue = error instanceof Error ? error.message : 'Revisa el ajuste global.';
  }
  const savedOrderSnapshot = orderSaveState.current.order;
  const persistedFinancialIssue = savedOrderSnapshot ? getPosOrderFinancialIssue(savedOrderSnapshot) : null;
  const financialIssue = manualTotalEdited ? null : persistedFinancialIssue;
  const preserveExplicitAdjustment = savedOrderSnapshot && !manualTotalEdited &&
    (persistedFinancialIssue || isPosCartSnapshotUnchanged(cart, savedOrderSnapshot));
  const financialSummary = getPosFinancialSummary(
    productSaleSubtotal, deliveryFeeValue, desiredTotal,
    preserveExplicitAdjustment ? savedOrderSnapshot : undefined,
  );
  const saleTotal = financialSummary.total;
  const paymentTotal = getPosPaymentTotal(payments);
  const difference = Math.round((paymentTotal - saleTotal) * 100) / 100;
  const cashPaymentMethodId = useMemo(() => {
    const methods = paymentMethods.data ?? [];
    return methods.find((method) => method.code === 'cash')?.id ?? methods[0]?.id ?? '';
  }, [paymentMethods.data]);
  const nequiPaymentMethodId = useMemo(() => {
    const methods = paymentMethods.data ?? [];
    return methods.find((method) => method.code === 'nequi')?.id ?? '';
  }, [paymentMethods.data]);
  const preferredPaymentMethodId = orderType === 'DELIVERY'
    ? nequiPaymentMethodId || cashPaymentMethodId
    : cashPaymentMethodId;
  const paymentMethodMap = useMemo(
    () => new Map((paymentMethods.data ?? []).map((method) => [method.id, method])),
    [paymentMethods.data],
  );

  const sortedPaymentMethods = useMemo(() => {
    const methods = paymentMethods.data ?? [];
    const priority: Record<string, number> = { cash: 0, nequi: 1, bold: 2 };
    return methods
      .filter((m) => m.code !== 'tarjeta' && m.code !== 'card')
      .sort((a, b) => {
        const pa = priority[a.code] ?? 99;
        const pb = priority[b.code] ?? 99;
        return pa - pb;
      });
  }, [paymentMethods.data]);

  useEffect(() => {
    if (!products.data?.length) {
      return;
    }

    setCart((current) =>
      current.map((item) => {
        const latestProduct = products.data.find((product) => product.id === item.productId);

        if (!latestProduct) {
          return item;
        }

        return {
          ...item,
          name: latestProduct.name,
          code: latestProduct.code,
          categoryName: latestProduct.category.name,
          kind: latestProduct.kind,
          stock: Number(latestProduct.currentStock),
        };
      }),
    );
  }, [products.data]);

  useEffect(() => {
    setPayments((current): PaymentRow[] => {
      if (current.length !== 1) {
        return current;
      }

      const onlyPayment: PaymentRow = current[0] ?? createPaymentRow();
      const nextAmount = buildPriceInput(saleTotal);

      if (onlyPayment.amount === nextAmount || parsePaymentAmount(onlyPayment.amount) === saleTotal) {
        return current;
      }

      return [{ ...onlyPayment, amount: nextAmount }];
    });
  }, [saleTotal]);

  useEffect(() => {
    if (!preferredPaymentMethodId) {
      return;
    }

    setPayments((current): PaymentRow[] => {
      if (current.length !== 1) {
        return current;
      }

      const onlyPayment: PaymentRow = current[0] ?? createPaymentRow();
      if (onlyPayment.paymentMethodId) {
        return current;
      }

      return [{ ...onlyPayment, paymentMethodId: preferredPaymentMethodId }];
    });
  }, [preferredPaymentMethodId]);

  const availableTables = useMemo(() => {
    const isCurrentTable = (tableId: string) =>
      activeOrderId && activeOrders.data?.some((order) => order.id === activeOrderId && order.tableId === tableId
        && order.status !== 'PAID' && order.status !== 'CANCELLED');

    return (tables.data ?? [])
      .filter((table) => {
        if (!table.isActive || table.status === 'OUT_OF_SERVICE') return false;
        // Solo mostrar mesas libres o la mesa actual que se está editando
        return table.status === 'FREE' || isCurrentTable(table.id);
      })
      .sort((a, b) => {
        // Ordenar numéricamente por label: Mesa 1, Mesa 2, ..., Mesa 10
        const na = parseInt(a.label.replace(/\D/g, ''), 10) || 0;
        const nb = parseInt(b.label.replace(/\D/g, ''), 10) || 0;
        return na - nb;
      });
  }, [tables.data, activeOrderId, activeOrders.data]);

  const orderIssues = [
    manualTotalIssue,
    financialIssue,
    orderSaveState.current.reloadRequired ? 'La comanda cambió. Recárgala antes de guardar o cobrar.' : null,
    !currentCash.data ? 'Abre una sesión de caja antes de trabajar con comandas.' : null,
    !cart.length ? 'Agrega al menos un producto a la comanda.' : null,
    orderType === 'DINE_IN' && !selectedTableId ? 'Selecciona una mesa para la comanda.' : null,
    orderType === 'DINE_IN' && selectedTableId && !availableTables.some(table => table.id === selectedTableId)
      ? 'La mesa no esta disponible para esta comanda. Verifica su reserva o asignacion.' : null,
    orderType === 'DELIVERY' && !deliveryReference.trim() ? 'Agrega una referencia para el domicilio.' : null,
    orderType === 'DELIVERY' && !customerPhone.trim() ? 'Agrega el teléfono del cliente para el domicilio.' : null,
    orderType === 'DELIVERY' && deliveryIsCalculating ? 'Espera a que termine el cálculo automático del domicilio.' : null,
    orderType === 'DELIVERY' && deliveryReference.trim() && !deliveryIsCalculating && !deliveryCanCheckout
      ? 'Calcula un domicilio valido antes de guardar o cobrar.'
      : null,
  ].filter(Boolean) as string[];

  const paymentIssues = payments.some((payment) => {
    const amount = parsePaymentAmount(payment.amount);
    if (!payment.paymentMethodId || !isPosMoneyAmount(amount) || amount <= 0) {
      return true;
    }

    const paymentMethod = paymentMethodMap.get(payment.paymentMethodId);
    if (paymentMethod?.code !== 'cash') {
      return false;
    }

    const receivedAmount = parseReceivedAmount(payment.receivedAmount);
    return !isPosMoneyAmount(receivedAmount) || (receivedAmount > 0 && receivedAmount < amount);
  });

  const checkoutIssues = [
    ...orderIssues,
    cart.length && paymentIssues ? 'Completa método y monto para cada pago.' : null,
    cart.length && !paymentIssues && difference !== 0
      ? `Ajusta el pago para cuadrar la cuenta (${formatCurrency(difference)}).`
      : null,
  ].filter(Boolean) as string[];

  const clearWorkspaceContext = useCallback(() => {
    router.replace(safePathname, { scroll: false });
  }, [router, safePathname]);

  const hydrateWorkspaceFromOrder = useCallback((order: ActiveOrder) => {
    if (orderSaveState.current.busy || orderSaveState.current.pendingItems) return;
    setLastReceipt(null);
    if (order.status === 'PAID') {
      setSelectedPaidOrderId(order.id);
      return;
    }
    if (order.status === 'CANCELLED') {
      toast.warning('La comanda fue cancelada y no se puede editar.');
      return;
    }
    setSelectedPaidOrderId(null);
    orderSaveState.current = { order, pendingItems: null, busy: false };
    latestDeliveryResolveId.current += 1;
    const persistedDesiredTotal = getPersistedDesiredTotal(order);
    setActiveOrderId(order.id);
    setOrderType(order.type);
    setOrderStatus(order.status);
    setSelectedTableId(order.tableId ?? '');
    setAssignedWaiterId(order.assignedWaiterId ?? '');
    setCustomerName(order.customerName ?? '');
    setCustomerPhone(order.customerPhone ?? '');
    setDeliveryReference(order.deliveryReference ?? '');
    setSelectedDeliveryLocation(null);
    const isCatalogQuote = order.deliveryPricingBreakdown?.some(row => row.code === 'OWNER_NEIGHBORHOOD_TARIFF');
    setDeliveryNeighborhood(order.deliveryZoneLabel ?? '');
    setCatalogSelection(isCatalogQuote ? order.deliveryZoneLabel ?? '' : '');
    setCatalogManualFee(isCatalogQuote && order.deliveryFeeEdited ? String(order.deliveryFee ?? 0) : '');
    setCatalogManualReason(isCatalogQuote && order.deliveryFeeEdited ? order.deliveryFeeEditReason ?? '' : '');
    setCatalogDirty(false);
    setDeliveryFee(Number(order.deliveryFee ?? 0));
    setDeliveryPricingEstimate(savedDeliveryQuote(order));
    setDeliveryCalculationStatus(order.deliveryPricingStatus ? 'READY' : 'PENDING');
    setDeliveryZoneLabel(order.deliveryZoneLabel ?? '');
    setDeliveryDistanceKm(order.deliveryDistanceKm != null ? Number(order.deliveryDistanceKm) : null);
    setOrderNotes(order.notes ?? '');
    setManualTotalEdited(false);
    setCart(buildCartFromOrder(order, products.data ?? []));
    setPayments([createPaymentRow(order.type === 'DELIVERY' ? nequiPaymentMethodId || cashPaymentMethodId : cashPaymentMethodId, buildPriceInput(order.subtotal))]);
    setManualSaleTotal(persistedDesiredTotal === null ? '' : buildPriceInput(persistedDesiredTotal));
  }, [cashPaymentMethodId, nequiPaymentMethodId, products.data]);

  // A deep link is a one-time workspace intent, not a subscription that may
  // overwrite a draft on every background query refresh.
  const routeContextKey = orderIdFromUrl ? `order:${orderIdFromUrl}` : tableIdFromUrl ? `table:${tableIdFromUrl}` : null;
  const appliedRouteContext = useRef<string | null>(null);
  const [hydratedRouteContext, setHydratedRouteContext] = useState<string | null>(null);
  const routeContextPending = Boolean(routeContextKey && hydratedRouteContext !== routeContextKey);
  const routeContextError = routeContextPending && (
    products.isError || paymentMethods.isError || (orderIdFromUrl ? orderFromUrl.isError ||
      (orderFromUrl.isSuccess && orderFromUrl.data?.id !== orderIdFromUrl) :
      tables.isError || activeOrders.isError || (tables.isSuccess && !tables.data?.some(table => table.id === tableIdFromUrl && table.isActive)))
  );

  useEffect(() => {
    if (!routeContextKey) {
      appliedRouteContext.current = null;
      setHydratedRouteContext(null);
      return;
    }
    if (appliedRouteContext.current === routeContextKey || routeContextError ||
      orderSaveState.current.busy || orderSaveState.current.pendingItems || !products.data || !paymentMethods.data) return;

    if (orderIdFromUrl) {
      const order = orderFromUrl.data;
      if (!order || order.id !== orderIdFromUrl) return;
      appliedRouteContext.current = routeContextKey;
      hydrateWorkspaceFromOrder(order);
    } else {
      if (!tables.data || !activeOrders.data) return;
      const selectedTable = tables.data.find(table => table.id === tableIdFromUrl && table.isActive);
      if (!selectedTable) return;
      const existingOrder = activeOrders.data.find(order => order.tableId === selectedTable.id);
      appliedRouteContext.current = routeContextKey;
      if (existingOrder) {
        if (orderSaveState.current.order?.id !== existingOrder.id) hydrateWorkspaceFromOrder(existingOrder);
      } else {
        latestDeliveryResolveId.current += 1;
        orderSaveState.current = { order: null, pendingItems: null, busy: false };
        setSelectedPaidOrderId(null);
        setActiveOrderId(null);
        setOrderType('DINE_IN');
        setOrderStatus('OPEN');
        setSelectedTableId(selectedTable.id);
        setAssignedWaiterId('');
        setCustomerName('');
        setCustomerPhone('');
        setDeliveryReference('');
        setSelectedDeliveryLocation(null);
        setDeliveryNeighborhood('');
        setCatalogSelection('');
        setCatalogManualFee('');
        setCatalogManualReason('');
        setCatalogDirty(false);
        setDeliveryFee(0);
        setDeliveryPricingEstimate(null);
        setDeliveryCalculationStatus('PENDING');
        setDeliveryZoneLabel('');
        setDeliveryDistanceKm(null);
        setOrderNotes('');
        setManualSaleTotal('');
        setManualTotalEdited(false);
        setCart([]);
        setPayments([createPaymentRow(cashPaymentMethodId, buildPriceInput(0))]);
      }
    }
    setHydratedRouteContext(routeContextKey);
    clearWorkspaceContext();
  }, [routeContextKey, routeContextError, orderIdFromUrl, orderFromUrl.data, tableIdFromUrl, tables.data,
    activeOrders.data, products.data, paymentMethods.data, cashPaymentMethodId, hydrateWorkspaceFromOrder, clearWorkspaceContext]);

  const addToCart = (product: Product) => {
    setLastReceipt(null);
    setCart((current) => {
      const existing = current.find((item) => item.productId === product.id);

      if (existing) {
        if (existing.kind === 'DIRECT_STOCK' && existing.quantity >= existing.stock) {
          toast.error(`Stock insuficiente para ${product.name}`);
          return current;
        }

        return current.map((item) =>
          item.productId === product.id ? { ...item, quantity: item.quantity + 1 } : item,
        );
      }

      if (product.kind === 'DIRECT_STOCK' && Number(product.currentStock) <= 0) {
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
          priceInput: buildPriceInput(product.salePrice),
          stock: Number(product.currentStock),
          quantity: 1,
          usesCustomPrice: false,
        },
      ];
    });
  };

  const updateItemPrice = (productId: string, rawValue: string) => {
    const parsedValue = parseCurrencyInput(rawValue);
    const nextPriceInput = sanitizeCurrencyInput(rawValue);

    setCart((current) =>
      current.map((item) =>
        item.productId === productId
          ? (() => {
              const latestProduct = (products.data ?? []).find((product) => product.id === productId);
              const latestSalePrice = latestProduct ? Number(latestProduct.salePrice) : item.price;

              if (!nextPriceInput) {
                return {
                  ...item,
                  priceInput: '',
                };
              }

              return {
                ...item,
                price: parsedValue > 0 ? parsedValue : item.price,
                priceInput: nextPriceInput,
                usesCustomPrice: parsedValue > 0 ? parsedValue !== latestSalePrice : item.usesCustomPrice,
              };
            })()
          : item,
      ),
    );
  };

  const normalizeItemPriceInput = (productId: string) => {
    setCart((current) =>
      current.map((item) =>
        item.productId === productId
          ? {
              ...item,
              priceInput: item.priceInput || buildPriceInput(item.price),
            }
          : item,
      ),
    );
  };

  const updateQuantity = (productId: string, nextQuantity: number) => {
    setCart((current) =>
      current
        .map((item) => {
          if (item.productId !== productId) {
            return item;
          }

          if (nextQuantity <= 0) {
            return null;
          }

          if (item.kind === 'DIRECT_STOCK' && nextQuantity > item.stock) {
            toast.error(`Stock insuficiente para ${item.name}`);
            return item;
          }

          return { ...item, quantity: nextQuantity };
        })
        .filter((item): item is CartItem => item !== null),
    );
  };

  const resetWorkspace = () => {
    latestDeliveryResolveId.current += 1;
    orderSaveState.current = { order: null, pendingItems: null, busy: false };
    setActiveOrderId(null);
    setCart([]);
    setPayments([createPaymentRow(cashPaymentMethodId, buildPriceInput(0))]);
    setDeliveryReference('');
    setDeliveryNeighborhood('');
    setCatalogSelection('');
    setCatalogManualFee('');
    setCatalogManualReason('');
    setCatalogDirty(false);
    setCustomerName('');
    setCustomerPhone('');
    setSelectedTableId('');
    setAssignedWaiterId('');
    setOrderType('TAKEAWAY');
    setDeliveryFee(0);
    setDeliveryPricingEstimate(null);
    setDeliveryCalculationStatus('PENDING');
    setDeliveryZoneLabel('');
    setDeliveryDistanceKm(null);
    setOrderStatus('OPEN');
    setOrderNotes('');
    setManualSaleTotal('');
    setManualTotalEdited(false);
  };

  const invalidateOperationalQueries = async (throwOnActiveOrdersError = false) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['products'] }),
      queryClient.invalidateQueries({ queryKey: ['pos-prepared-availability'] }),
      queryClient.invalidateQueries({ queryKey: ['pos-cart-availability'] }),
      queryClient.invalidateQueries({ queryKey: ['tables'] }),
      queryClient.invalidateQueries({ queryKey: ['orders-active'] }, { throwOnError: throwOnActiveOrdersError }),
      queryClient.invalidateQueries({ queryKey: ['cash-current'] }),
      queryClient.invalidateQueries({ queryKey: ['current-cash'] }),
      queryClient.invalidateQueries({ queryKey: ['daily-report'] }),
      queryClient.invalidateQueries({ queryKey: ['reports-operational'] }),
      queryClient.invalidateQueries({ queryKey: ['sale-counters'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-movements'] }),
      queryClient.invalidateQueries({ queryKey: ['daily-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['reports-range'] }),
      queryClient.invalidateQueries({ queryKey: ['best-sellers'] }),
      queryClient.invalidateQueries({ queryKey: ['daily-closures'] }),
    ]);
  };

  const refreshOperationalInBackground = () => {
    void invalidateOperationalQueries(true).catch(() => {
      toast.warning('La operación se guardó, pero no se pudo actualizar toda la vista.');
    });
  };

  const removeSettledActiveOrder = (orderId: string) => {
    // A fetch started before the write must not put the old editable card back.
    // Only touch the active list, not the separate paid-to-serve queues.
    void queryClient.cancelQueries({ queryKey: ['orders-active'], exact: true });
    queryClient.setQueryData<ActiveOrder[]>(['orders-active'], orders =>
      orders?.filter(order => order.id !== orderId));
  };

  const createReceiptData = (sale: CompletedSale): ThermalReceiptData => ({
    ...buildReceiptIdentity(sale, user ? { id: user.sub, fullName: user.fullName } : null),
    saleId: sale.id,
    businessName: receiptSettings.businessName,
    address: receiptSettings.address,
    phone: receiptSettings.phone,
    whatsappUrl: receiptSettings.whatsappUrl,
    receiptFooter: receiptSettings.receiptFooter,
    saleNumber: sale.number,
    issuedAt: sale.soldAt,
    channelLabel: saleChannelLabels[sale.channel],
    referenceLabel: sale.tableLabel ?? sale.deliveryReference ?? null,
    customerLabel: sale.customerName,
    notes: sale.notes,
    items: sale.items.map((item) => ({
      name: item.product.name,
      quantity: Number(item.quantity),
      unitPrice: Number(item.unitPrice),
      total: Number(item.totalPrice),
    })),
    payments: sale.payments.map((payment) => ({
      name: payment.paymentMethod.name,
      amount: Number(payment.amount),
      receivedAmount: payment.receivedAmount != null ? Number(payment.receivedAmount) : null,
      changeAmount: payment.changeAmount != null ? Number(payment.changeAmount) : null,
    })),
    subtotal: Number(sale.subtotal),
    manualCharge: Number(sale.manualCharge ?? 0),
    discount: Number(sale.discount ?? 0),
    deliveryFee: Number(sale.deliveryFee ?? 0),
    total: Number(sale.total),
  });

  const { mutate: estimateDeliveryPricingMutate } = useMutation({
    mutationFn: (payload: {
      requestKey: string;
      orderSubtotal: number;
      addressText: string;
      neighborhood?: string;
      catalogNeighborhood?: string;
      catalogManualFee?: number;
      catalogManualReason?: string;
      reference: string;
      location?: DeliveryResolvedLocation | null;
    }) =>
      apiFetch<DeliveryPricingEstimate>('/delivery-pricing/estimate', {
        method: 'POST',
        body: JSON.stringify({
          orderSubtotal: payload.orderSubtotal,
          addressText: payload.addressText || undefined,
          neighborhood: payload.neighborhood || undefined,
          catalogNeighborhood: payload.catalogNeighborhood,
          catalogManualFee: payload.catalogManualFee,
          catalogManualReason: payload.catalogManualReason,
          reference: payload.reference || undefined,
          city: 'Jamundí',
          state: 'Valle del Cauca',
          country: 'Colombia',
          location: payload.location
            ? {
                provider: payload.location.provider,
                placeId: payload.location.placeId,
                formattedAddress: payload.location.formattedAddress,
                latitude: payload.location.latitude,
                longitude: payload.location.longitude,
                confidence: payload.location.confidence,
              }
            : undefined,
          customerId: undefined,
        }),
      }).then((result) => ({ result, requestKey: payload.requestKey })),
    onMutate: () => {
      setDeliveryCalculationStatus('CALCULATING');
    },
    onSuccess: ({ result, requestKey }) => {
      if (requestKey !== latestDeliveryEstimateKey.current) {
        return;
      }

      setDeliveryPricingEstimate(result);
      if (result.reasonCode === 'OWNER_NEIGHBORHOOD_TARIFF' && result.zoneLabel && !catalogSelection) {
        setCatalogSelection(result.zoneLabel);
      }
      setDeliveryZoneLabel(result.zoneLabel ?? '');
      setDeliveryDistanceKm(result.distanceKm);
      setDeliveryCalculationStatus('READY');

      const availability = getDeliveryAvailability(result);
      if (!availability.quoteAvailable || typeof result.finalFee !== 'number' || !Number.isFinite(result.finalFee) || result.finalFee < 0) {
        setDeliveryFee(0);
        toast.warning(availability.humanMessage);
        return;
      }

      if (result.pricingStatus === 'LOCAL_FREE') {
        setDeliveryFee(0);
        toast.success('Domicilio gratis');
        return;
      }

      setDeliveryFee(result.finalFee);
      toast.success('Domicilio estimado');
    },
    onError: (_error, payload) => {
      if (payload.requestKey !== latestDeliveryEstimateKey.current) return;
      setDeliveryCalculationStatus('ERROR');
      setDeliveryPricingEstimate(null);
      setDeliveryFee(0);
      if (selectedDeliveryLocation?.provider === 'openrouteservice') {
        setSelectedDeliveryLocation(null);
        void deliveryLocationSearch.refetch();
      }
      toast.error('No se pudo estimar. Reintenta.');
    },
  });

  const buildDeliveryEstimatePayload = useCallback(() => {
    const addressText = deliveryReference.trim();
    const neighborhood = catalogSelection || deliveryNeighborhood.trim();
    const catalogFields = catalogSelection ? {
      catalogNeighborhood: catalogSelection,
      catalogManualFee: catalogManualFee === '' ? undefined : Number(catalogManualFee),
      catalogManualReason: catalogManualFee === '' ? undefined : catalogManualReason.trim(),
    } : {};
    const quoteSubtotal = deliveryQuoteSubtotal(productSaleSubtotal, orderSaveState.current.order);
    const requestKey = JSON.stringify({
      orderSubtotal: quoteSubtotal,
      addressText,
      neighborhood,
      ...catalogFields,
      reference: addressText,
      locationProvider: selectedDeliveryLocation?.provider ?? null,
      placeId: selectedDeliveryLocation?.placeId ?? null,
      latitude: selectedDeliveryLocation?.latitude ?? null,
      longitude: selectedDeliveryLocation?.longitude ?? null,
    });

    return {
      requestKey,
      orderSubtotal: quoteSubtotal,
      addressText,
      neighborhood,
      ...catalogFields,
      reference: addressText,
      location: selectedDeliveryLocation,
    };
  }, [deliveryNeighborhood, deliveryReference, productSaleSubtotal, selectedDeliveryLocation, catalogSelection, catalogManualFee, catalogManualReason]);

  useEffect(() => {
    deliveryPricingEstimateRef.current = deliveryPricingEstimate;
  }, [deliveryPricingEstimate]);

  const requestDeliveryEstimate = useCallback((force = false) => {
    if (orderType !== 'DELIVERY' || !deliveryReference.trim()) {
      return;
    }

    const savedOrder = orderSaveState.current.order;
    if (savedOrder?.type === 'DELIVERY' && savedOrder.deliveryReference === deliveryReference && !selectedDeliveryLocation && !catalogDirty &&
      ['LOCAL_FREE', 'AUTO_PRICED'].includes(savedOrder.deliveryPricingStatus ?? '')) {
      latestDeliveryEstimateKey.current = '';
      lastSubmittedDeliveryEstimateKey.current = '';
      setDeliveryPricingEstimate(savedDeliveryQuote(savedOrder));
      setDeliveryFee(Number(savedOrder.deliveryFee ?? 0));
      setDeliveryZoneLabel(savedOrder.deliveryZoneLabel ?? '');
      setDeliveryDistanceKm(savedOrder.deliveryDistanceKm != null ? Number(savedOrder.deliveryDistanceKm) : null);
      setDeliveryCalculationStatus('READY');
      if (force) toast.info('Esta comanda conserva la tarifa de domicilio guardada.');
      return;
    }

    const payload = buildDeliveryEstimatePayload();
    latestDeliveryEstimateKey.current = payload.requestKey;
    if (!force && lastSubmittedDeliveryEstimateKey.current === payload.requestKey) {
      setDeliveryCalculationStatus(deliveryPricingEstimateRef.current ? 'READY' : 'PENDING');
      return;
    }

    lastSubmittedDeliveryEstimateKey.current = payload.requestKey;
    estimateDeliveryPricingMutate(payload);
  }, [buildDeliveryEstimatePayload, deliveryReference, estimateDeliveryPricingMutate, orderType, selectedDeliveryLocation, catalogDirty]);

  useEffect(() => {
    if (orderType !== 'DELIVERY') {
      setCatalogSelection('');
      setCatalogManualFee('');
      setCatalogManualReason('');
      setCatalogDirty(false);
      latestDeliveryResolveId.current += 1;
      latestDeliveryEstimateKey.current = '';
      lastSubmittedDeliveryEstimateKey.current = '';
      setDeliveryPricingEstimate(null);
      setDeliveryCalculationStatus('PENDING');
      setDeliveryFee(0);
      setDeliveryZoneLabel('');
      setDeliveryDistanceKm(null);
      setSelectedDeliveryLocation(null);
      return;
    }

    if (!deliveryReference.trim()) {
      latestDeliveryEstimateKey.current = '';
      lastSubmittedDeliveryEstimateKey.current = '';
      setDeliveryPricingEstimate(null);
      setDeliveryCalculationStatus('PENDING');
      setDeliveryFee(0);
      setDeliveryZoneLabel('');
      setDeliveryDistanceKm(null);
      setSelectedDeliveryLocation(null);
      return;
    }

    const savedOrder = orderSaveState.current.order;
    if (savedOrder?.type === 'DELIVERY' && savedOrder.deliveryReference === deliveryReference && !selectedDeliveryLocation && !catalogDirty) {
      if (['LOCAL_FREE', 'AUTO_PRICED'].includes(savedOrder.deliveryPricingStatus ?? '')) requestDeliveryEstimate(false);
      return;
    }

    setDeliveryCalculationStatus('CALCULATING');
    const timeout = window.setTimeout(() => requestDeliveryEstimate(false), 950);
    return () => window.clearTimeout(timeout);
  }, [deliveryReference, orderType, requestDeliveryEstimate, selectedDeliveryLocation, catalogDirty]);

  const persistOrder = async () => {
    if (manualTotalIssue) throw new Error(manualTotalIssue);
    if (financialIssue) throw new Error(financialIssue);
    if (orderType === 'DELIVERY' && !deliveryCanCheckout) {
      throw new Error('Calcula un domicilio válido antes de guardar.');
    }
    const saved = await persistPosOrderDraft({
      state: orderSaveState.current,
      cart,
      desiredTotal: desiredTotal !== null || manualTotalEdited ? desiredTotal : undefined,
      metadata: {
        type: orderType,
        status: orderStatus,
        tableId: orderType === 'DINE_IN' ? selectedTableId : '',
        assignedWaiterId: orderType === 'DINE_IN' && assignedWaiterId ? assignedWaiterId : undefined,
        customerName: customerName || '',
        customerPhone: customerPhone || '',
        deliveryReference: orderType === 'DELIVERY' ? deliveryReference || '' : '',
        deliveryLatitude: orderType === 'DELIVERY' ? selectedDeliveryLocation?.latitude ?? undefined : undefined,
        deliveryLongitude: orderType === 'DELIVERY' ? selectedDeliveryLocation?.longitude ?? undefined : undefined,
        deliveryLocationProvider: orderType === 'DELIVERY' ? selectedDeliveryLocation?.provider ?? undefined : undefined,
        deliveryLocationPlaceId: orderType === 'DELIVERY' ? selectedDeliveryLocation?.placeId ?? undefined : undefined,
        deliveryLocationFormattedAddress: orderType === 'DELIVERY' ? selectedDeliveryLocation?.formattedAddress ?? undefined : undefined,
        deliveryLocationConfidence: orderType === 'DELIVERY' ? selectedDeliveryLocation?.confidence ?? undefined : undefined,
        expectedDeliveryFee: orderType === 'DELIVERY' ? deliveryFee : undefined,
        ...(orderType === 'DELIVERY' && catalogSelection && (!orderSaveState.current.order || catalogDirty ||
          orderSaveState.current.order.deliveryReference !== deliveryReference || selectedDeliveryLocation) ? {
          catalogNeighborhood: catalogSelection,
          catalogManualFee: catalogManualFee === '' ? undefined : Number(catalogManualFee),
          catalogManualReason: catalogManualFee === '' ? undefined : catalogManualReason.trim(),
        } : {}),
        notes: orderNotes || '',
      },
      request: apiFetch,
      onPersisted: (order) => {
        setActiveOrderId(order.id);
        setCart((current) => rebasePosCartSnapshots(current, order));
      },
    });
    setCatalogDirty(false);
    return saved;
  };

  const saveOrder = useMutation({
    retry: false,
    mutationFn: async () => {
      if (orderType === 'DELIVERY' && !deliveryCanCheckout) {
        throw new Error('Calcula un domicilio válido antes de guardar.');
      }

      // Guardar cliente con find-or-create (anti-duplicados)
      if (orderType === 'DELIVERY' && customerPhone && customerPhone.length >= 10) {
        apiFetch('/orders/customers/find-or-create', {
          method: 'POST',
          body: JSON.stringify({
            phone: customerPhone,
            fullName: customerName || undefined,
            defaultAddress: deliveryReference || undefined,
          }),
        }).catch(() => { /* no bloquear si falla */ });
      }

      return persistOrder();
    },
    onSuccess: () => {
      toast.success(activeOrderId ? 'Pedido guardado' : 'Pedido abierto — listo para el siguiente');
      // Limpiar workspace para agilidad: nuevo pedido sin clicks extra
      resetWorkspace();
      clearWorkspaceContext();
      refreshOperationalInBackground();
    },
    onError: (error) => {
      if (orderType === 'DELIVERY' && deliveryQuoteNeedsRefresh(error)) {
        setDeliveryPricingEstimate(null);
        setDeliveryCalculationStatus('PENDING');
        if (selectedDeliveryLocation?.provider === 'openrouteservice') {
          setSelectedDeliveryLocation(null);
          void deliveryLocationSearch.refetch();
        }
      }
      toast.error(error instanceof Error ? error.message : 'No pudimos guardar la comanda. Intenta de nuevo.');
    },
  });

  const cancelOrder = useMutation({
    mutationFn: (orderId: string | null) =>
      orderId
        ? apiFetch(`/orders/${orderId}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'CANCELLED' }),
          })
        : Promise.reject(new Error('No hay comanda activa')),
    onSuccess: (_response, orderId) => {
      if (orderId) removeSettledActiveOrder(orderId);
      toast.success('Comanda cancelada');
      resetWorkspace();
      clearWorkspaceContext();
      refreshOperationalInBackground();
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos cancelar la comanda. Intenta de nuevo.'),
  });

  const checkoutOrder = usePosCheckoutOrchestrator({
    activeOrderId,
    orderType,
    deliveryCanCheckout,
    persistOrder,
    orderNotes,
    payments,
    paymentMethodMap,
    createReceiptData,
    onReceiptReady: setLastReceipt,
    resetWorkspace,
    clearWorkspaceContext,
    removeSettledActiveOrder,
    refreshOperationalInBackground,
  });

  const workspacePending = routeContextPending || saveOrder.isPending || checkoutOrder.isPending || cancelOrder.isPending || reloadPending;
  const cartHeading = useRef<HTMLHeadingElement>(null);
  const focusDraft = () => {
    const heading = cartHeading.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    const surface = heading.closest<HTMLElement>('.operational-scroll');
    if (surface && window.matchMedia('(max-width: 1023px)').matches) {
      surface.scrollTo({ top: surface.scrollTop + heading.getBoundingClientRect().top - surface.getBoundingClientRect().top - 8 });
    } else {
      heading.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
  };
  const storedServiceOrder = orderSaveState.current.order;
  const serviceDraftDirty = Boolean(storedServiceOrder && (
    !isPosCartSnapshotUnchanged(cart, storedServiceOrder) ||
    orderType !== storedServiceOrder.type ||
    (selectedTableId || '') !== (storedServiceOrder.tableId || '') ||
    (orderType === 'DINE_IN' && assignedWaiterId !== (storedServiceOrder.assignedWaiterId ?? '')) ||
    orderNotes !== (storedServiceOrder.notes || '') ||
    customerName !== (storedServiceOrder.customerName || '') ||
    customerPhone !== (storedServiceOrder.customerPhone || '') ||
    deliveryReference !== (storedServiceOrder.deliveryReference || '') ||
    saleTotal !== Number(storedServiceOrder.subtotal) || Boolean(manualTotalIssue) ||
    Boolean(selectedDeliveryLocation)
  ));
  const canServeStoredOrder = storedServiceOrder && !storedServiceOrder.servedAt &&
    storedServiceOrder.status !== 'SERVED' && storedServiceOrder.status !== 'CANCELLED';

  if (routeContextError) {
    return <StatusBanner tone="danger" title="No se pudo abrir la comanda solicitada"
      description="No se modificó ningún pedido. Verifica la mesa o comanda antes de continuar."
      action={<Button variant="secondary" onClick={clearWorkspaceContext}>Volver al POS</Button>} />;
  }

  return (
    <fieldset disabled={workspacePending} aria-busy={workspacePending} className="min-w-0 space-y-4 border-0 p-3 sm:space-y-6 sm:p-6 lg:p-8" data-testid="pos-page">
      <PosPageHeader
        mobileCartAction={!selectedPaidOrderId ? (
          <Button type="button" variant="secondary" className="sm:hidden" aria-controls="pos-draft-heading" onClick={focusDraft}>
            Ver carrito{cart.length > 0 ? ` (${cart.length})` : ''}
          </Button>
        ) : null}
        hasActiveOrder={Boolean(activeOrderId)}
        hasDraft={Boolean(cart.length)}
        onNewOrder={() => {
          if (saveOrder.isPending || checkoutOrder.isPending || cancelOrder.isPending) return;
          setSelectedPaidOrderId(null);
          setLastReceipt(null);
          resetWorkspace();
          clearWorkspaceContext();
        }}
      />

      <PosOperationalMetrics
        isCashOpen={Boolean(currentCash.data)}
        activeOrdersCount={operational.data?.operations?.activeOrdersCount ?? activeOrders.data?.length ?? 0}
        occupiedTablesCount={operational.data?.operations?.occupiedTablesCount ?? 0}
        saleTotal={selectedPaidOrderId ? paidSelection.order?.subtotal ?? null : completedReceipt?.total ?? saleTotal}
        completed={Boolean(completedReceipt)}
        hasActiveOrder={Boolean(activeOrderId || selectedPaidOrderId)}
      />

      {routeContextPending ? <p role="status" data-testid="pos-route-context-pending" className="text-sm font-semibold text-stone-600">Consultando la mesa o comanda solicitada...</p> : null}

      {!currentCash.data ? (
        <StatusBanner
          tone="warning"
          title="La caja está cerrada — No se puede vender"
          description="Abre caja antes de registrar ventas o comandas."
        />
      ) : null}

      <div className="grid gap-4 min-[1000px]:grid-cols-[minmax(0,1.08fr)_minmax(340px,0.92fr)] xl:grid-cols-[minmax(0,1.08fr)_minmax(380px,0.92fr)] xl:gap-6">
        <div className="min-w-0 space-y-4 xl:space-y-6">
          <fieldset disabled={Boolean(selectedPaidOrderId)} className="min-w-0 border-0 p-0">
          {!selectedPaidOrderId ? (
            <div className="mb-2 hidden justify-end sm:flex xl:hidden">
              <Button
                type="button"
                variant="secondary"
                aria-controls="pos-draft-heading"
                onClick={focusDraft}
              >
                Ver carrito{cart.length > 0 ? ` (${cart.length})` : ''}
              </Button>
            </div>
          ) : null}
          <PosProductBrowser
            search={search}
            categoryFilter={categoryFilter}
            categories={categories}
            filteredProducts={filteredProducts}
            isLoading={products.isLoading}
            onSearchChange={setSearch}
            onCategoryFilterChange={setCategoryFilter}
            onAddToCart={addToCart}
            availabilityByProductId={preparedStockByProductId}
          />
          </fieldset>

          <PosActiveOrdersPanel
            search={orderSearch}
            onSearchChange={setOrderSearch}
            orders={activeOrders.data}
            isLoading={activeOrders.isLoading}
            activeOrderId={selectedPaidOrderId ?? activeOrderId}
            notificationAction={!selectedPaidOrderId && storedServiceOrder && activeOrderId === storedServiceOrder.id &&
              ['TAKEAWAY', 'COUNTER', 'DELIVERY'].includes(storedServiceOrder.type) && storedServiceOrder.status !== 'CANCELLED' ? (
                <PosAutomaticNotice orderId={storedServiceOrder.id} disabled={serviceDraftDirty || saveOrder.isPending || checkoutOrder.isPending ||
                    cancelOrder.isPending || Boolean(orderSaveState.current.reloadRequired) || orderSaveState.current.busy} />
              ) : undefined}
            pendingServiceOrders={serviceQueue.data}
            pendingOrderDetails={canReadPendingService && !paidOrderContext.isError ? paidOrderContext.data : undefined}
            serviceQueueUnavailable={serviceQueue.isError || serviceQueue.isStaleData || paidOrderContext.isError}
            onSelectPaidOrder={(orderId) => {
              if (workspacePending) return;
              setSelectedPaidOrderId(orderId);
            }}
            onSelectOrder={async (order) => {
              if (saveOrder.isPending || checkoutOrder.isPending || cancelOrder.isPending) return;
              // Viewing a paid ticket never owns or replaces the editable draft.
              if (selectedPaidOrderId && !orderSaveState.current.reloadRequired) {
                if (orderSaveState.current.order?.id === order.id) {
                  setSelectedPaidOrderId(null);
                  return;
                }
                if ((serviceDraftDirty || (!activeOrderId && cart.length > 0)) &&
                  !window.confirm('Hay cambios sin guardar. ¿Quieres descartarlos para abrir otra comanda?')) return;
              }
              if (orderSaveState.current.reloadRequired) {
                setReloadPending(true);
                try {
                  const refreshed = await apiFetch<ActiveOrder>(`/orders/${order.id}`);
                  hydrateWorkspaceFromOrder(refreshed);
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : 'No pudimos recargar la comanda.');
                } finally {
                  setReloadPending(false);
                }
                return;
              }
              hydrateWorkspaceFromOrder(order);
            }}
          />
        </div>

          {selectedPaidOrderId ? <PosPaidOrderDetails key={selectedPaidOrderId} orderId={selectedPaidOrderId}
            onClose={() => setSelectedPaidOrderId(null)} /> : <Card className="flex min-w-0 flex-col xl:sticky xl:top-24 xl:self-start">
          <div className="flex items-center justify-between gap-4">
            <div>
                <h2 id="pos-draft-heading" ref={cartHeading} tabIndex={-1} className="text-lg font-semibold max-xl:scroll-mt-32 lg:text-[1.12rem]">
                {activeOrderId ? 'Editar pedido' : 'Nuevo pedido'}
              </h2>
            </div>
            <Badge tone={activeOrderId ? 'info' : 'success'}>{activeOrderId ? 'Pedido en curso' : 'Borrador'}</Badge>
          </div>

          {cartStockBlocker ? (
            <StatusBanner
              tone="warning"
              title="El carrito supera el inventario disponible"
              description={stockAvailabilityMessage(cartStockBlocker)}
            />
          ) : null}
          {currentCartAvailability.isError && cart.length > 0 ? (
            <StatusBanner
              tone="warning"
              title="No se pudo verificar el inventario"
              description="El sistema comprobará nuevamente las existencias antes de cobrar."
            />
          ) : null}
          {!completedReceipt ? <PosCartPanel
            cart={cart}
            financialSummary={financialSummary}
            paymentTotal={paymentTotal}
            difference={difference}
            orderType={orderType}
            deliveryFeeValue={deliveryFeeValue}
            deliveryZoneValue={deliveryZoneValue}
            manualSaleTotal={manualSaleTotal}
            onManualSaleTotalChange={(value) => {
              setManualSaleTotal(value);
              setManualTotalEdited(true);
            }}
            onResetManualSaleTotal={() => {
              setManualSaleTotal('');
              setManualTotalEdited(true);
            }}
            onUpdateQuantity={updateQuantity}
            onUpdateItemPrice={updateItemPrice}
            onNormalizeItemPriceInput={normalizeItemPriceInput}
          /> : null}

          <PosLastReceiptPanel
            receipt={completedReceipt}
            printingEnabled={thermalPrinter.data?.enabled === true && !thermalPrinter.isError}
            printingIssue={thermalPrinter.isError ? 'No pudimos consultar la configuracion de impresion.'
              : thermalPrinter.isLoading ? 'Consultando configuracion de impresion...' : undefined}
            onRetryPrinting={thermalPrinter.isError ? () => { void thermalPrinter.refetch(); } : undefined}
            onPrint={async (receipt) => {
              try {
                await openSaleReceiptPdf(receipt.saleId);
              } catch (error) {
                toast.error(error instanceof Error ? error.message : 'No fue posible abrir la impresión del ticket.');
              }
            }}
            onClose={() => setLastReceipt(null)}
          />
          {completedReceipt ? <PosSaleNoticeStatus saleId={completedReceipt.saleId} /> : null}

          <PosOrderMetadataPanel
            orderType={orderType}
            orderStatus={orderStatus}
            isServed={Boolean(storedServiceOrder?.servedAt) || storedServiceOrder?.status === 'SERVED'}
            selectedTableId={selectedTableId}
            assignedWaiterId={assignedWaiterId}
            eligibleWaiters={eligibleWaiters.data ?? []}
            eligibleWaitersLoading={eligibleWaiters.isLoading || eligibleWaiters.isFetching}
            onAssignedWaiterChange={setAssignedWaiterId}
            availableTables={availableTables}
            orderNotes={orderNotes}
            onOrderTypeChange={setOrderType}
            onOrderStatusChange={setOrderStatus}
            onSelectedTableChange={(id) => { setSelectedTableId(id); setAssignedWaiterId(''); }}
            onOrderNotesChange={setOrderNotes}
            deliverySlot={(
              <PosDeliveryPanel
                showDeliveryDetails={orderType === 'DELIVERY'}
                deliveryVisualState={deliveryVisualState}
                deliveryPrimaryWarning={deliveryPrimaryWarning}
                deliveryShouldShowFee={deliveryShouldShowFee}
                deliveryPricingEstimate={deliveryPricingEstimate}
                deliveryFeeValue={deliveryFeeValue}
                deliveryFinalFeeLabel={deliveryFinalFeeLabel}
                deliveryDistanceLabel={deliveryDistanceLabel}
                deliveryEtaLabel={deliveryEtaLabel}
                deliveryZoneDisplay={deliveryZoneDisplay}
                deliveryStatus={deliveryStatus}
                deliveryCanCheckout={deliveryCanCheckout}
                deliveryIsCalculating={deliveryIsCalculating}
                deliveryReference={deliveryReference}
                deliveryNeighborhood={deliveryNeighborhood}
                catalog={deliveryCatalog.data ?? []}
                catalogSelection={catalogSelection}
                catalogManualFee={catalogManualFee}
                catalogManualReason={catalogManualReason}
                onCatalogSelect={(value) => {
                  if (!value && orderSaveState.current.order?.deliveryPricingBreakdown?.some(row => row.code === 'OWNER_NEIGHBORHOOD_TARIFF')) return;
                  setCatalogSelection(value);
                  setDeliveryNeighborhood(value);
                  setCatalogManualFee('');
                  setCatalogManualReason('');
                  invalidateCatalogQuote();
                }}
                onCatalogManualFee={(value) => {
                  setCatalogManualFee(value);
                  if (!value) setCatalogManualReason('');
                  invalidateCatalogQuote();
                }}
                onCatalogManualReason={(value) => {
                  setCatalogManualReason(value);
                  invalidateCatalogQuote();
                }}
                deliverySearchQuery={deliverySearchQuery}
                selectedDeliveryLocation={selectedDeliveryLocation}
                deliveryLocationSuggestions={deliveryLocationSearch.data?.suggestions ?? []}
                deliveryLocationSearchIsFetching={deliveryLocationSearch.isFetching}
                deliveryLocationSearchIssue={getDeliverySearchIssue(deliveryLocationSearch.data?.warnings, deliveryLocationSearch.isError)}
                resolveDeliveryLocationPending={resolveDeliveryLocation.isPending}
                customerName={customerName}
                customerPhone={customerPhone}
                customerLookupFullName={customerLookup.data?.fullName ?? null}
                customerLookupFetched={customerLookup.isFetched}
                onRequestDeliveryEstimate={() => requestDeliveryEstimate(true)}
                onCustomerNameChange={setCustomerName}
                onCustomerPhoneChange={(value) => {
                  setCustomerPhone(value);
                  setCustomerLookupEnabled(false);
                }}
                onCustomerPhoneBlur={() => {
                  if (customerPhone.length >= 10) setCustomerLookupEnabled(true);
                }}
                onDeliveryReferenceChange={(value) => {
                  latestDeliveryResolveId.current += 1;
                  latestDeliveryEstimateKey.current = '';
                  lastSubmittedDeliveryEstimateKey.current = '';
                  setDeliveryReference(value);
                  setCatalogManualFee('');
                  setCatalogManualReason('');
                  setCatalogDirty(true);
                  setSelectedDeliveryLocation(null);
                  setDeliveryPricingEstimate(null);
                  setDeliveryCalculationStatus('PENDING');
                  setDeliveryFee(0);
                  setDeliveryZoneLabel('');
                  setDeliveryDistanceKm(null);
                }}
                onDeliveryNeighborhoodChange={(value) => {
                  latestDeliveryResolveId.current += 1;
                  latestDeliveryEstimateKey.current = '';
                  lastSubmittedDeliveryEstimateKey.current = '';
                  setDeliveryNeighborhood(value);
                  const match = (deliveryCatalog.data ?? []).find(row =>
                    row.name.localeCompare(value.trim(), 'es-CO', { sensitivity: 'base' }) === 0);
                  if (match) setCatalogSelection(match.name);
                  setCatalogDirty(true);
                  setSelectedDeliveryLocation(null);
                  setDeliveryPricingEstimate(null);
                  setDeliveryCalculationStatus('PENDING');
                  setDeliveryFee(0);
                  setDeliveryZoneLabel('');
                  setDeliveryDistanceKm(null);
                }}
                onSelectDeliverySuggestion={(suggestion) => resolveDeliveryLocation.mutate(suggestion)}
              />
            )}
          />

          <PosOrderReadinessBanner
            orderIssues={orderIssues}
            hasActiveOrder={Boolean(activeOrderId)}
          />

          <PosPaymentPanel
            activeOrderId={activeOrderId}
            payments={payments}
            sortedPaymentMethods={sortedPaymentMethods}
            paymentMethodMap={paymentMethodMap}
            checkoutIssues={checkoutIssues}
            onPaymentMethodChange={(index, paymentMethodId) =>
              setPayments((current) =>
                current.map((entry, entryIndex) =>
                  entryIndex === index
                    ? { ...entry, paymentMethodId, receivedAmount: '' }
                    : entry,
                ),
              )
            }
            onPaymentAmountChange={(index, amount) =>
              setPayments((current) =>
                current.map((entry, entryIndex) =>
                  entryIndex === index ? { ...entry, amount } : entry,
                ),
              )
            }
            onReceivedAmountChange={(index, receivedAmount) =>
              setPayments((current) =>
                current.map((entry, entryIndex) =>
                  entryIndex === index ? { ...entry, receivedAmount } : entry,
                ),
              )
            }
            onRemovePayment={(index) => setPayments((current) => current.filter((_, entryIndex) => entryIndex !== index))}
          />

          <PosOrderCommitActions
            serveAction={canServeStoredOrder && storedServiceOrder ? (
              <ServeOrderButton key={storedServiceOrder.id} orderId={storedServiceOrder.id}
                expectedRevision={storedServiceOrder.revision}
                disabled={serviceDraftDirty || saveOrder.isPending || checkoutOrder.isPending || cancelOrder.isPending ||
                  Boolean(orderSaveState.current.reloadRequired) || orderSaveState.current.busy}
                className="w-full font-bold"
                onServed={async () => {
                  const refreshed = await apiFetch<ActiveOrder>(`/orders/${storedServiceOrder.id}`);
                  hydrateWorkspaceFromOrder(refreshed);
                  await invalidateOperationalQueries();
                }} />
            ) : undefined}
            hasCartItems={Boolean(cart.length)}
            hasActiveOrder={Boolean(activeOrderId)}
            orderIssues={orderIssues}
            checkoutIssues={checkoutIssues}
            savePending={saveOrder.isPending || checkoutOrder.isPending || cancelOrder.isPending}
            cancelPending={cancelOrder.isPending || saveOrder.isPending || checkoutOrder.isPending}
            checkoutPending={checkoutOrder.isPending || saveOrder.isPending || cancelOrder.isPending}
            orderTotal={saleTotal}
            onResetWorkspace={() => {
              if (saveOrder.isPending || checkoutOrder.isPending || cancelOrder.isPending) return;
              resetWorkspace();
            }}
            onSaveOrder={() => saveOrder.mutate()}
            onCancelOrder={() => cancelOrder.mutate(activeOrderId)}
            onCheckoutOrder={() => checkoutOrder.mutate()}
          />
          {canServeStoredOrder && serviceDraftDirty ? (
            <p role="status" className="mt-2 text-sm text-stone-600">Guarda los cambios antes de marcar SERVIDA.</p>
          ) : null}
        </Card>}
      </div>

    </fieldset>
  );
}
