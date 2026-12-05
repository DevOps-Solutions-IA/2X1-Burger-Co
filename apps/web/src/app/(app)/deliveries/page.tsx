'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { MetricCard } from '@/components/ui/metric-card';
import { StatStrip } from '@/components/ui/stat-strip';
import { SectionTitle } from '@/components/ui/section-title';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { StatusBanner } from '@/components/ui/status-banner';
import { useAuth } from '@/features/auth/auth-provider';
import { canReadDeliveryWorkspace, deliveryContact, deliveryErrorMessage, isDeliveryOrderReady, isDeliverySnapshotFresh } from '@/features/delivery/delivery-workspace';
import { matchesDeliverySearch } from './operations-presentation';
import { apiFetch, apiFetchBlob, subscribeOperationalStream } from '@/lib/api';
import { formatCurrency, formatDateTime } from '@/lib/format';
import { Bike, CheckCircle2, Clock3, Copy, ExternalLink, MapPinned, Navigation, RefreshCw, Search, TriangleAlert, UserRound } from 'lucide-react';
import { toast } from 'sonner';

type DeliveryWorkflowStatus = 'PENDING_ASSIGNMENT' | 'ASSIGNED' | 'IN_TRANSIT' | 'DELIVERED' | 'ISSUE';
type DeliveryIssueType =
  | 'CUSTOMER_UNREACHABLE'
  | 'INCOMPLETE_ADDRESS'
  | 'LOCATION_MISMATCH'
  | 'PAYMENT_PENDING'
  | 'DELIVERY_REJECTED'
  | 'ROUTE_INCIDENT'
  | 'OTHER';

type DeliveryReceiptStatus = {
  orderId: string;
  orderNumber: string;
  version: number;
  status: 'ACTIVE';
  total: number;
  deliveryFee: number;
  lastGeneratedAt: string;
  sendStatus: 'NOT_REQUESTED' | 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED_NO_PHONE' | 'SKIPPED_CHANNEL_BLOCKED';
  sentAt: string | null;
};

const receiptSendStatusLabels: Record<DeliveryReceiptStatus['sendStatus'], string> = {
  NOT_REQUESTED: 'Sin solicitar',
  PENDING: 'Pendiente',
  SENT: 'Enviada',
  FAILED: 'Fallida',
  SKIPPED_NO_PHONE: 'Sin teléfono',
  SKIPPED_CHANNEL_BLOCKED: 'Canal no disponible',
};

const receiptSendStatusTone: Record<DeliveryReceiptStatus['sendStatus'], string> = {
  NOT_REQUESTED: 'bg-stone-100 text-stone-600',
  PENDING: 'bg-amber-100 text-amber-700',
  SENT: 'bg-emerald-100 text-emerald-700',
  FAILED: 'bg-red-100 text-red-700',
  SKIPPED_NO_PHONE: 'bg-amber-100 text-amber-700',
  SKIPPED_CHANNEL_BLOCKED: 'bg-stone-100 text-stone-600',
};

type DeliveryOrder = {
  id: string;
  number: string;
  status: 'OPEN' | 'IN_PREPARATION' | 'SERVED' | 'PAYMENT_PENDING' | 'PAID' | 'CANCELLED';
  servedAt?: string | null;
  deliveryAddressNormalized?: string | null;
  notes?: string | null;
  items: Array<{ productId: string; quantity: number | string; notes?: string | null; product: { name: string } }>;
  customerName: string | null;
  customerPhone: string | null;
  deliveryReference: string | null;
  deliveryLatitude: number | string | null;
  deliveryLongitude: number | string | null;
  deliveryLogisticsLatitude?: number | string | null;
  deliveryLogisticsLongitude?: number | string | null;
  deliveryLogisticsReceivedAt?: string | null;
  deliveryDestinationProvenance?: string | null;
  deliveryDistanceKm: number | string | null;
  deliveryZoneLabel: string | null;
  deliveryFee: number | string;
  assignedRiderId: string | null;
  assignedRider: { id: string; fullName: string } | null;
  deliveryWorkflowStatus: DeliveryWorkflowStatus | null;
  deliveryIssues: Array<{
    id: string;
    issueType: DeliveryIssueType;
    summary: string;
    details: string | null;
    createdAt: string;
  }>;
  whatsappDeliveryOrder?: {
    id: string;
    status: string;
    paymentStatus: string;
    paymentMethod: string | null;
    publicPaymentTokenExpiresAt: string | null;
    paymentLinkCreatedAt: string | null;
    paymentLinkLastOpenedAt: string | null;
    paymentLinkOpenCount: number;
    paymentMethodSelectedAt: string | null;
    manuallyVerifiedAt: string | null;
    manuallyVerifiedById: string | null;
    orderReference: string | null;
    onlinePaymentProvider: string | null;
    providerPaymentId: string | null;
    providerReference: string | null;
    providerCheckoutUrl: string | null;
    providerStatus: string | null;
    onlinePaymentCreatedAt: string | null;
    onlinePaymentExpiresAt: string | null;
    onlinePaymentPaidAt: string | null;
    webhookLastEventAt: string | null;
    webhookEventCount: number;
    paymentFailureReason: string | null;
    paymentReviewReason: string | null;
    source: string;
    createdByAgentNameSnapshot: string;
    customerNameSnapshot: string | null;
    customerPhoneSnapshot: string | null;
    manuallyVerifiedBy: { id: string; fullName: string; accessName: string | null } | null;
    paymentEvents: Array<{
      id: string;
      eventType: string;
      paymentMethod: string | null;
      previousStatus: string | null;
      newStatus: string;
      message: string | null;
      createdAt: string;
      actor: { id: string; fullName: string; accessName: string | null } | null;
    }>;
  } | null;
  subtotal: number | string;
  updatedAt: string;
};

type DeliveryLocationInboxItem = {
  id: string;
  rawSenderJid: string | null;
  normalizedSenderPhone: string | null;
  matchStatus: 'PENDING' | 'APPLIED' | 'REQUIRES_REVIEW' | 'IGNORED';
  matchedRule: string | null;
  processingNotes: string | null;
  receivedAt: string;
  candidateOrders: Array<{
    id: string;
    number: string;
    customerName: string | null;
    customerPhone: string | null;
    updatedAt: string;
  }>;
};

type OperationalAlert = {
  id: string;
  type: string;
  module: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  title: string;
  message: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
};

type User = {
  id: string;
  fullName: string;
};

type DeliveryQueueFilter =
  | 'all'
  | 'pending'
  | 'assigned'
  | 'intransit'
  | 'issue'
  | 'sofia'
  | 'manual'
  | 'unselected'
  | 'online_pending'
  | 'nequi_pending'
  | 'cash'
  | 'paid'
  | 'manual_review'
  | 'failed';

const workflowLabels: Record<DeliveryWorkflowStatus, string> = {
  PENDING_ASSIGNMENT: 'Pendiente',
  ASSIGNED: 'Asignado',
  IN_TRANSIT: 'En camino',
  DELIVERED: 'Entregado',
  ISSUE: 'Novedad',
};

const sofiaPaymentStatusLabels: Record<string, string> = {
  UNSELECTED: 'Pago sin seleccionar',
  CASH_ON_DELIVERY: 'Efectivo contra entrega',
  PENDING_MANUAL_VERIFICATION: 'Nequi por verificar',
  PENDING_ONLINE_PAYMENT: 'Online pendiente',
  PAID: 'Pagado',
  FAILED: 'Pago fallido',
  MANUAL_REVIEW: 'Revisión manual',
  CANCELLED: 'Pago cancelado',
};

function sofiaPaymentSummary(order: DeliveryOrder) {
  const payment = order.whatsappDeliveryOrder;
  if (!payment) return 'Pago sin seleccionar';
  const statusLabel = sofiaPaymentStatusLabels[payment.paymentStatus] ?? payment.paymentStatus;
  const methodLabel =
    payment.paymentMethod === 'CASH'
      ? 'Efectivo'
      : payment.paymentMethod === 'NEQUI_MANUAL'
        ? 'Nequi manual'
        : payment.paymentMethod === 'ONLINE'
          ? 'Online futuro'
          : 'Sin método';
  return `${statusLabel} · ${methodLabel}`;
}

function sofiaPaymentStatusTone(status?: string | null) {
  if (status === 'CASH_ON_DELIVERY') return 'border-amber-200 bg-amber-50 text-amber-800';
  if (status === 'PENDING_MANUAL_VERIFICATION') return 'border-sky-200 bg-sky-50 text-sky-800';
  if (status === 'PENDING_ONLINE_PAYMENT') return 'border-stone-200 bg-stone-50 text-stone-800';
  if (status === 'PAID') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  if (status === 'FAILED' || status === 'CANCELLED') return 'border-red-200 bg-red-50 text-red-800';
  if (status === 'MANUAL_REVIEW') return 'border-brand-200 bg-brand-50 text-brand-700';
  return 'border-stone-200 bg-stone-50 text-stone-700';
}

function sofiaPaymentStatusLabel(status?: string | null) {
  return status ? (sofiaPaymentStatusLabels[status] ?? status) : 'Pago sin seleccionar';
}

const DELIVERY_ADMIN_SELECTION_KEY = 'inventory_fastfood_delivery_admin_selection';
const DELIVERY_INBOX_SELECTION_KEY = 'inventory_fastfood_delivery_admin_inbox_selection';

function isSofiaDeliveryOrder(order: DeliveryOrder) {
  return (
    order.whatsappDeliveryOrder?.source === 'WHATSAPP_SOFIA' ||
    order.whatsappDeliveryOrder?.createdByAgentNameSnapshot === 'Sofía'
  );
}

function formatSyncLabel(timestamp?: number) {
  if (!timestamp) {
    return 'Sin sincronización reciente';
  }

  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 5) {
    return 'Actualizado hace instantes';
  }
  if (seconds < 60) {
    return `Actualizado hace ${seconds}s`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `Actualizado hace ${minutes} min`;
  }
  return `Actualizado ${formatDateTime(new Date(timestamp).toISOString())}`;
}



export default function DeliveriesPage() {
  const { user } = useAuth();
  const canRead = canReadDeliveryWorkspace(user);
  const privileged = Boolean(user?.roles.some(role => ['admin', 'cashier', 'supervisor'].includes(role)));
  const canAssign = privileged && Boolean(user?.permissions.includes('delivery.assign'));
  const canUpdate = Boolean(user?.permissions.includes('delivery.update'));
  const queryClient = useQueryClient();
  const previousOrdersRef = useRef<Map<string, DeliveryOrder>>(new Map());
  const hasSeenLiveDataRef = useRef(false);
  const [riderSelection, setRiderSelection] = useState<Record<string, string>>(() => {
    if (typeof window === 'undefined') {
      return {};
    }

    try {
      const raw = window.localStorage.getItem(DELIVERY_ADMIN_SELECTION_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [inboxSelection, _setInboxSelection] = useState<Record<string, string>>(() => {
    if (typeof window === 'undefined') {
      return {};
    }

    try {
      const raw = window.localStorage.getItem(DELIVERY_INBOX_SELECTION_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [queueFilter, setQueueFilter] = useState<DeliveryQueueFilter>('all');
  const [showAlerts, setShowAlerts] = useState(false);
  const [showAllAlerts, setShowAllAlerts] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [deliveryConfirmation, setDeliveryConfirmation] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [failureAt, setFailureAt] = useState(0);
  const mutationLock = useRef(false);

  const deliveries = useQuery({
    queryKey: ['delivery-admin-orders', user?.sub, user?.permissions, user?.roles],
    queryFn: () => apiFetch<DeliveryOrder[]>('/orders/delivery-active'),
    enabled: canRead,
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 3_000,
  });
  const deliveryLocationInbox = useQuery({
    queryKey: ['delivery-location-inbox', user?.sub],
    queryFn: () => apiFetch<DeliveryLocationInboxItem[]>('/orders/delivery-location-inbox?status=REQUIRES_REVIEW'),
    enabled: canRead && privileged,
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 3_000,
  });
  const operationalAlerts = useQuery({
    queryKey: ['operational-alerts', 'deliveries', user?.sub],
    queryFn: () => apiFetch<OperationalAlert[]>('/orders/operational-alerts?module=deliveries'),
    enabled: canRead,
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 3_000,
  });
  const users = useQuery({
    queryKey: ['delivery-riders', user?.sub, user?.permissions],
    queryFn: () => apiFetch<User[]>('/orders/delivery-riders'),
    enabled: canRead && canAssign,
  });

  const actionsReady = canRead && online && deliveries.isFetchedAfterMount && !deliveries.isError &&
    !deliveries.isFetching && deliveries.dataUpdatedAt > failureAt && isDeliverySnapshotFresh(deliveries.dataUpdatedAt);

  async function guardedMutation<T>(allowed: boolean, run: () => Promise<T>) {
    if (!allowed || !actionsReady || mutationLock.current) throw new Error('Actualiza la lista y verifica tus permisos antes de continuar.');
    mutationLock.current = true;
    try { return await run(); }
    catch (error) { setFailureAt(Date.now()); throw error; }
    finally { mutationLock.current = false; }
  }

  const riders = users.data ?? [];

  const assignRider = useMutation({
    mutationFn: ({ orderId, riderId }: { orderId: string; riderId: string }) =>
      guardedMutation(canAssign, async () => {
        const result = await apiFetch<{ id: string; assignedRiderId: string }>(`/orders/${orderId}/assign-rider`, {
        method: 'POST',
        body: JSON.stringify({ riderId }),
        });
        if (result.id !== orderId || result.assignedRiderId !== riderId) throw new Error('Asignación sin confirmar. Actualiza antes de reintentar.');
        return result;
      }),
    onSuccess: async () => {
      toast.success('Domiciliario asignado');
      await queryClient.refetchQueries({ queryKey: ['delivery-admin-orders'], type: 'active' });
    },
    onError: (error) => toast.error(deliveryErrorMessage(error)),
  });
  const _resolveInbox = useMutation({
    mutationFn: ({ inboxId, orderId, ignore }: { inboxId: string; orderId?: string; ignore?: boolean }) =>
      apiFetch(`/orders/delivery-location-inbox/${inboxId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          orderId,
          ignore,
        }),
      }),
    onSuccess: async () => {
      toast.success('Ubicación pendiente procesada');
      await Promise.all([
        queryClient.refetchQueries({ queryKey: ['delivery-location-inbox'], type: 'active' }),
        queryClient.refetchQueries({ queryKey: ['delivery-admin-orders'], type: 'active' }),
        queryClient.refetchQueries({ queryKey: ['operational-alerts', 'deliveries'], type: 'active' }),
      ]);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'No fue posible procesar la ubicación pendiente'),
  });
  const updateAlert = useMutation({
    mutationFn: ({ alertId, status }: { alertId: string; status: 'ACKNOWLEDGED' | 'RESOLVED' }) =>
      guardedMutation(Boolean(user?.permissions.includes('orders.update')), () => apiFetch(`/orders/operational-alerts/${alertId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      })),
    onSuccess: async () => {
      await queryClient.refetchQueries({ queryKey: ['operational-alerts', 'deliveries'], type: 'active' });
    },
    onError: (error) => toast.error(deliveryErrorMessage(error)),
  });

  const updateWorkflow = useMutation({
    mutationFn: ({
      orderId,
      workflowStatus,
      notes,
      issueType,
    }: {
      orderId: string;
      workflowStatus: DeliveryWorkflowStatus;
      notes?: string;
      issueType?: DeliveryIssueType;
    }) =>
      guardedMutation(canUpdate, async () => {
        const result = await apiFetch<{ id: string; deliveryWorkflowStatus: DeliveryWorkflowStatus }>(`/orders/${orderId}/delivery-workflow`, {
        method: 'POST',
        body: JSON.stringify({ workflowStatus, notes, issueType }),
        });
        if (result.id !== orderId || result.deliveryWorkflowStatus !== workflowStatus) throw new Error('Estado sin confirmar. Actualiza antes de reintentar.');
        return result;
      }),
    onSuccess: async () => {
      await queryClient.refetchQueries({ queryKey: ['delivery-admin-orders'], type: 'active' });
    },
    onError: (error) => toast.error(deliveryErrorMessage(error)),
  });

  const summary = useMemo(() => {
    const rows = deliveries.data ?? [];
    const sofiaRows = rows.filter(isSofiaDeliveryOrder);
    return {
      total: rows.length,
      pending: rows.filter((row) => !row.deliveryWorkflowStatus || row.deliveryWorkflowStatus === 'PENDING_ASSIGNMENT').length,
      assigned: rows.filter((row) => row.deliveryWorkflowStatus === 'ASSIGNED').length,
      inTransit: rows.filter((row) => row.deliveryWorkflowStatus === 'IN_TRANSIT').length,
      issue: rows.filter((row) => row.deliveryWorkflowStatus === 'ISSUE').length,
      sofia: sofiaRows.length,
      manual: rows.filter((row) => !isSofiaDeliveryOrder(row)).length,
      unselected: sofiaRows.filter((row) => row.whatsappDeliveryOrder?.paymentStatus === 'UNSELECTED').length,
      onlinePending: sofiaRows.filter((row) => row.whatsappDeliveryOrder?.paymentStatus === 'PENDING_ONLINE_PAYMENT').length,
      nequiPending: sofiaRows.filter((row) => row.whatsappDeliveryOrder?.paymentStatus === 'PENDING_MANUAL_VERIFICATION').length,
      cashOnDelivery: sofiaRows.filter((row) => row.whatsappDeliveryOrder?.paymentStatus === 'CASH_ON_DELIVERY').length,
      paid: sofiaRows.filter((row) => row.whatsappDeliveryOrder?.paymentStatus === 'PAID').length,
      manualReview: sofiaRows.filter((row) => row.whatsappDeliveryOrder?.paymentStatus === 'MANUAL_REVIEW').length,
      failed: sofiaRows.filter((row) => row.whatsappDeliveryOrder?.paymentStatus === 'FAILED').length,
    };
  }, [deliveries.data]);
  const pendingInboxCount = deliveryLocationInbox.data?.length ?? 0;
  const criticalAlertCount = (operationalAlerts.data ?? []).filter((alert) => alert.severity === 'CRITICAL').length;
  const openAlertCount = (operationalAlerts.data ?? []).length;

  const filterOrder = (order: DeliveryOrder) => {
    if (!matchesDeliverySearch(order, search)) return false;
    if (queueFilter === 'all') return true;
    if (queueFilter === 'pending') return !order.deliveryWorkflowStatus || order.deliveryWorkflowStatus === 'PENDING_ASSIGNMENT';
    if (queueFilter === 'assigned') return order.deliveryWorkflowStatus === 'ASSIGNED';
    if (queueFilter === 'intransit') return order.deliveryWorkflowStatus === 'IN_TRANSIT';
    if (queueFilter === 'issue') return order.deliveryWorkflowStatus === 'ISSUE';
    if (queueFilter === 'sofia') return isSofiaDeliveryOrder(order);
    if (queueFilter === 'manual') return !isSofiaDeliveryOrder(order);
    if (queueFilter === 'unselected') return isSofiaDeliveryOrder(order) && order.whatsappDeliveryOrder?.paymentStatus === 'UNSELECTED';
    if (queueFilter === 'online_pending') return isSofiaDeliveryOrder(order) && order.whatsappDeliveryOrder?.paymentStatus === 'PENDING_ONLINE_PAYMENT';
    if (queueFilter === 'nequi_pending') return isSofiaDeliveryOrder(order) && order.whatsappDeliveryOrder?.paymentStatus === 'PENDING_MANUAL_VERIFICATION';
    if (queueFilter === 'cash') return isSofiaDeliveryOrder(order) && order.whatsappDeliveryOrder?.paymentStatus === 'CASH_ON_DELIVERY';
    if (queueFilter === 'paid') return isSofiaDeliveryOrder(order) && order.whatsappDeliveryOrder?.paymentStatus === 'PAID';
    if (queueFilter === 'manual_review') return isSofiaDeliveryOrder(order) && order.whatsappDeliveryOrder?.paymentStatus === 'MANUAL_REVIEW';
    if (queueFilter === 'failed') return isSofiaDeliveryOrder(order) && order.whatsappDeliveryOrder?.paymentStatus === 'FAILED';
    return true;
  };
  const selectedOrder = (deliveries.data ?? []).find((o) => o.id === selectedOrderId) ?? null;
  const selectedContact = selectedOrder ? deliveryContact(selectedOrder) : null;
  const mapTitles = {
    LOGISTICS: 'Ubicación compartida para la entrega',
    COMMERCIAL: 'Destino de la cotización',
    HISTORICAL: 'Ubicación histórica de procedencia desconocida',
    ADDRESS: 'Dirección escrita del pedido',
  };
  const canOperateSelected = canUpdate && (privileged || selectedOrder?.assignedRiderId === user?.sub);
  const canClaimSelected = canUpdate && !privileged && user?.roles.includes('delivery') && selectedOrder &&
    !selectedOrder.assignedRiderId && (!selectedOrder.deliveryWorkflowStatus || selectedOrder.deliveryWorkflowStatus === 'PENDING_ASSIGNMENT');
  const selectedSnapshot = selectedOrder ? JSON.stringify([selectedOrder.id, selectedOrder.updatedAt,
    selectedOrder.deliveryWorkflowStatus, selectedOrder.assignedRiderId]) : null;
  const mutationPending = assignRider.isPending || updateWorkflow.isPending || updateAlert.isPending;

  const receiptStatus = useQuery({
    queryKey: ['delivery-receipt-status', user?.sub, selectedOrder?.id],
    queryFn: () => apiFetch<DeliveryReceiptStatus>(`/orders/${selectedOrder?.id}/delivery-receipt-status`),
    enabled: canRead && Boolean(selectedOrder?.id),
    refetchInterval: 30_000,
  });
  const receiptHistory = useQuery({
    queryKey: ['delivery-receipt-history', user?.sub, selectedOrder?.id],
    queryFn: () => apiFetch<{ currentVersion: number; versions: Array<{
      version: number; status: 'ACTIVE' | 'REPLACED'; generatedAt: string; summary: string; newTotal: number | null;
    }> }>(`/orders/${selectedOrder?.id}/delivery-receipt-history`),
    enabled: canRead && Boolean(selectedOrder?.id),
    refetchInterval: 30_000,
  });

  const openCurrentReceipt = useMutation({
    mutationFn: async (orderId: string) => {
      const blob = await apiFetchBlob(`/orders/${orderId}/delivery-receipt`);
      return URL.createObjectURL(blob);
    },
    onSuccess: (url) => {
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No se pudo abrir la cuenta vigente.'),
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(DELIVERY_ADMIN_SELECTION_KEY, JSON.stringify(riderSelection));
  }, [riderSelection]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(DELIVERY_INBOX_SELECTION_KEY, JSON.stringify(inboxSelection));
  }, [inboxSelection]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    const currentOrders = deliveries.data ?? [];
    const nextMap = new Map(currentOrders.map((order) => [order.id, order]));

    if (!hasSeenLiveDataRef.current) {
      previousOrdersRef.current = nextMap;
      if (currentOrders.length > 0) {
        hasSeenLiveDataRef.current = true;
      }
      return;
    }

    for (const order of currentOrders) {
      const previous = previousOrdersRef.current.get(order.id);
      if (!previous) {
        continue;
      }

      if (previous.deliveryWorkflowStatus !== order.deliveryWorkflowStatus && order.deliveryWorkflowStatus) {
        const riderName = order.assignedRider?.fullName ?? 'Sin asignar';
        if (order.deliveryWorkflowStatus === 'ASSIGNED') {
          toast.info(`${order.number} fue asignado a ${riderName}.`);
        } else if (order.deliveryWorkflowStatus === 'IN_TRANSIT') {
          toast.info(`${order.number} salió a entrega con ${riderName}.`);
        } else if (order.deliveryWorkflowStatus === 'DELIVERED') {
          toast.success(`${order.number} fue marcado como entregado.`);
        } else if (order.deliveryWorkflowStatus === 'ISSUE') {
          toast.warning(`${order.number} tiene una novedad registrada.`);
        }
      }

      if (order.deliveryLogisticsReceivedAt && previous.deliveryLogisticsReceivedAt !== order.deliveryLogisticsReceivedAt) {
        toast.success(`${order.number} recibió ubicación en vivo.`);
      }
    }

    for (const [orderId, previous] of previousOrdersRef.current.entries()) {
      if (nextMap.has(orderId)) {
        continue;
      }

      toast.info(`${previous.number} salió de la cola activa. Verifica si ya fue entregado o cerrado.`);
    }

    previousOrdersRef.current = nextMap;
  }, [deliveries.data]);

  useEffect(
    () =>
      canRead ? subscribeOperationalStream(
        (event) => {
          const isRelevantEvent =
            event.type === 'operational.refresh'
              ? event.scope === 'all' || event.scope === 'orders'
              : event.type === 'delivery.location.received' ||
                event.type === 'delivery.location.pending' ||
                event.type === 'delivery.workflow.updated' ||
                event.type === 'operational.alert.updated' ||
                (event.type === 'order.updated' && event.orderType === 'DELIVERY');

          if (!isRelevantEvent) {
            return;
          }

          void Promise.all([
            queryClient.refetchQueries({ queryKey: ['delivery-admin-orders'], type: 'active' }),
            queryClient.refetchQueries({ queryKey: ['delivery-location-inbox'], type: 'active' }),
            queryClient.refetchQueries({ queryKey: ['operational-alerts', 'deliveries'], type: 'active' }),
            queryClient.invalidateQueries({ queryKey: ['delivery-receipt-status'] }),
            queryClient.invalidateQueries({ queryKey: ['delivery-receipt-history'] }),
          ]);
        },
        setStreamStatus,
      ) : undefined,
    [canRead, queryClient],
  );

  useEffect(() => {
    const refetch = async () => {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: ['delivery-admin-orders'], type: 'active' }),
        queryClient.refetchQueries({ queryKey: ['delivery-location-inbox'], type: 'active' }),
        queryClient.refetchQueries({ queryKey: ['operational-alerts', 'deliveries'], type: 'active' }),
      ]);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refetch();
      }
    };

    const handleOnline = () => {
      void refetch();
    };

    window.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [queryClient]);

  if (!canRead) return <StatusBanner tone="warning" title="Acceso restringido" description="Necesitas un rol autorizado y permisos de lectura de pedidos y domicilios." />;

  return (
    <div className="min-w-0 space-y-4 p-3 sm:space-y-6 sm:p-6 lg:p-8" data-testid="deliveries-workspace">
      <SectionTitle
        eyebrow="Operación de reparto"
        title="Domicilios"
        description="Coordina repartos y consulta sus cuentas."
        status={<Badge tone={streamStatus === 'open' ? 'success' : 'warning'}>
          {streamStatus === 'open' ? 'En vivo' : 'Consulta cada 10 s'}
        </Badge>}
        actions={<Button variant="secondary" disabled={!online || deliveries.isFetching || mutationPending} onClick={() => { void deliveries.refetch(); }}>
          <RefreshCw aria-hidden="true" className={'h-4 w-4 ' + (deliveries.isFetching ? 'motion-safe:animate-spin' : '')} />Actualizar
        </Button>}
      />

      {deliveries.isError ? <StatusBanner tone="danger" title="No pudimos actualizar los domicilios" description="El último estado puede haber cambiado. Las acciones están bloqueadas hasta confirmar la lista."
        action={<Button variant="secondary" disabled={!online || deliveries.isFetching} onClick={() => { void deliveries.refetch(); }}>Reintentar consulta</Button>} /> : null}
      {!online ? <StatusBanner tone="warning" title="Sin conexión" description="Puedes consultar el último estado recibido. Reconecta y actualiza antes de operar." /> : null}
      {operationalAlerts.isError || (privileged && deliveryLocationInbox.isError) ? <StatusBanner tone="warning" title="Revisión operativa incompleta" description="No se pudieron confirmar todas las alertas o ubicaciones pendientes."
        action={<Button variant="secondary" disabled={!online || operationalAlerts.isFetching || deliveryLocationInbox.isFetching} onClick={() => { void operationalAlerts.refetch(); if (privileged) void deliveryLocationInbox.refetch(); }}>Reintentar revisión</Button>} /> : null}
      {failureAt >= deliveries.dataUpdatedAt && failureAt > 0 ? <StatusBanner tone="warning" title="Operación sin confirmar" description="Actualiza la lista para comprobar el resultado antes de volver a intentar." /> : null}
      {!canAssign && !canUpdate ? <StatusBanner tone="info" title="Acceso de consulta" description="Puedes revisar pedidos, cuentas e historial. Las acciones requieren los permisos de asignación o actualización de domicilios." /> : null}


      <StatStrip
        className="sm:hidden"
        label="Resumen operativo de domicilios"
        items={[
          { label: 'Pendientes', value: String(summary.pending), tone: 'warning' },
          { label: 'Asignados', value: String(summary.assigned), tone: 'neutral' },
          { label: 'En camino', value: String(summary.inTransit), tone: 'success' },
          { label: 'Revisar', value: String(pendingInboxCount + openAlertCount), tone: criticalAlertCount > 0 ? 'danger' : pendingInboxCount + openAlertCount > 0 ? 'warning' : 'neutral' },
        ]}
      />
      <div className="hidden gap-3 sm:grid sm:grid-cols-2 xl:grid-cols-4" aria-label="Resumen operativo">
        <MetricCard compact label="Pendientes" value={String(summary.pending)} hint="Sin repartidor" icon={<Clock3 className="h-5 w-5" />} accent="warning" />
        <MetricCard compact label="Asignados" value={String(summary.assigned)} hint="Con responsable" icon={<UserRound className="h-5 w-5" />} />
        <MetricCard compact label="En camino" value={String(summary.inTransit)} hint="Repartos activos" icon={<Navigation className="h-5 w-5" />} accent="success" />
        <MetricCard compact label="Revisar" value={String(pendingInboxCount + openAlertCount)} hint={pendingInboxCount + ' ubicaciones · ' + openAlertCount + ' alertas'} icon={<TriangleAlert className="h-5 w-5" />} accent={criticalAlertCount > 0 ? 'danger' : pendingInboxCount + openAlertCount > 0 ? 'warning' : 'ink'} />
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.08fr)_minmax(380px,0.92fr)]">
        <div className="min-w-0 space-y-6">
          <Card className="min-w-0 overflow-hidden p-0 md:p-0" data-testid="deliveries-queue-panel">
            <div className="space-y-3 border-b border-stone-100 px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="text-base font-semibold">Bandeja de domicilios</h2>
                <Badge tone="default">{summary.total} activos</Badge>
                <p role="status" className="ml-auto text-[11px] text-stone-500">
                  {deliveries.isFetching ? 'Actualizando…' : formatSyncLabel(deliveries.dataUpdatedAt)}
                </p>
              </div>
              <div>
                <label htmlFor="delivery-search" className="sr-only">Buscar pedido, cliente, teléfono o dirección</label>
                <div className="relative">
                  <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
                  <Input id="delivery-search" type="search" className="pl-9" value={search} onChange={event => setSearch(event.target.value)} placeholder="Número, cliente, dirección o repartidor" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-5" role="group" aria-label="Filtros de domicilios" data-testid="deliveries-status-filter">
                {([
                  ['all', 'Todos', summary.total], ['pending', 'Pendientes', summary.pending],
                  ['assigned', 'Asignados', summary.assigned], ['intransit', 'En camino', summary.inTransit],
                  ['issue', 'Novedades', summary.issue],
                ] as const).map(([tab, label, count]) => <button key={tab} type="button"
                  aria-pressed={queueFilter === tab} onClick={() => setQueueFilter(tab)}
                  data-testid={'deliveries-filter-' + tab}
                  className={'inline-flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-xl border px-2 py-2 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 ' +
                    (queueFilter === tab ? 'border-brand-400 bg-brand-50 text-brand-900' : 'border-stone-200 bg-white text-stone-600 hover:border-brand-300')}>
                  {label}<span className="tabular-nums">{count}</span>
                </button>)}
              </div>
              <details className="rounded-2xl border border-stone-200 bg-stone-50/60 px-3 py-1">
                <summary className="min-h-11 cursor-pointer py-3 text-[13px] font-semibold text-stone-600 focus-visible:ring-4 focus-visible:ring-brand-100">
                  Origen y estado de pago
                </summary>
                <div className="flex flex-wrap gap-2 pb-3" role="group" aria-label="Filtros de origen y pagos" data-testid="deliveries-sofia-ops-filters">
                  {([
                    ['sofia', 'Sofía', summary.sofia], ['manual', 'Manual', summary.manual],
                    ['unselected', 'Sin pago', summary.unselected], ['online_pending', 'Online pendiente', summary.onlinePending],
                    ['nequi_pending', 'Nequi por verificar', summary.nequiPending], ['cash', 'Efectivo contra entrega', summary.cashOnDelivery],
                    ['paid', 'Pagados', summary.paid], ['manual_review', 'Revisión manual', summary.manualReview], ['failed', 'Fallidos', summary.failed],
                  ] as const).map(([tab, label, count]) => <button key={tab} type="button"
                    aria-pressed={queueFilter === tab} onClick={() => setQueueFilter(tab)}
                    data-testid={'deliveries-filter-' + tab.replace('_', '-')}
                    className={'inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 ' +
                      (queueFilter === tab ? 'border-brand-400 bg-brand-50 text-brand-900' : 'border-stone-200 bg-white text-stone-600 hover:border-brand-300')}>
                    {label}<span className="tabular-nums">{count}</span>
                  </button>)}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 pb-3 text-xs text-stone-500" data-testid="deliveries-sofia-ops-summary">
                  <span>Sofía: {summary.sofia}</span><span>Manual: {summary.manual}</span>
                  <span>{summary.onlinePending} online · {summary.nequiPending} Nequi · {summary.cashOnDelivery} efectivo</span>
                  <span>Pagados: {summary.paid} · Revisión manual: {summary.manualReview}</span>
                </div>
              </details>
            </div>

            <div className="hide-scrollbar max-h-[54rem] overflow-y-auto p-4 md:p-5" data-testid="deliveries-queue-list">
              <div className="grid items-stretch gap-3 md:grid-cols-2">
                {deliveries.isLoading ? Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-48 rounded-[1.5rem]" />) : null}
                {deliveries.isSuccess && (deliveries.data ?? []).filter(filterOrder).length === 0 ? <div className="md:col-span-2">
                  <EmptyState title="Sin domicilios en este filtro" description="Cambia de filtro o espera nuevos pedidos." icon={<Bike className="h-8 w-8" />} />
                </div> : null}
                {(deliveries.data ?? []).filter(filterOrder).map(order => {
                  const isSelected = selectedOrderId === order.id;
                  const isSofia = isSofiaDeliveryOrder(order);
                  return <button key={order.id} type="button" aria-pressed={isSelected}
                    onClick={() => setSelectedOrderId(order.id)}
                    data-testid={isSofia ? 'deliveries-sofia-queue-item' : 'deliveries-queue-item'}
                    className={'flex min-h-[13rem] min-w-0 flex-col rounded-[1.5rem] border p-4 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 ' +
                      (isSelected ? 'border-brand-400 bg-brand-50 shadow-[0_8px_24px_rgba(255,159,28,0.12)]' : 'border-stone-200 bg-white hover:border-brand-300 hover:shadow-soft')}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="break-all text-[15px] font-bold text-ink">{order.number}</p>
                      <Badge tone={order.deliveryWorkflowStatus === 'ISSUE' ? 'warning' : order.deliveryWorkflowStatus === 'IN_TRANSIT' ? 'success' : 'neutral'}>
                        {order.deliveryWorkflowStatus ? workflowLabels[order.deliveryWorkflowStatus] : 'Pendiente'}
                      </Badge>
                    </div>
                    <p className="mt-3 break-words text-[13px] font-bold text-ink">{order.customerName || 'Sin cliente'}</p>
                    <p className="mt-1 break-words text-xs text-stone-500">{order.customerPhone || 'Sin teléfono'}</p>
                    <p className="mt-2 break-words text-[13px] leading-5 text-stone-600">{order.deliveryAddressNormalized || order.deliveryReference || 'Sin dirección registrada'}</p>
                    <p className="mt-2 text-xs text-stone-500">Repartidor: {order.assignedRider?.fullName ?? 'Sin asignar'}</p>
                    {isSofia ? <div className="mt-3 flex flex-wrap gap-1.5">
                      <span className="rounded-full border border-brand-200 bg-brand-100 px-2 py-1 text-[10px] font-bold text-brand-900" data-testid="deliveries-sofia-order-chip">Sofía / WhatsApp</span>
                      <span className={'rounded-full border px-2 py-1 text-[10px] font-semibold ' + sofiaPaymentStatusTone(order.whatsappDeliveryOrder?.paymentStatus)} data-testid="deliveries-sofia-payment-status">
                        {sofiaPaymentStatusLabel(order.whatsappDeliveryOrder?.paymentStatus)}
                      </span>
                      {order.whatsappDeliveryOrder?.orderReference ? <span className="break-all text-xs text-brand-700">{order.whatsappDeliveryOrder.orderReference}</span> : null}
                    </div> : null}
                    <div className="mt-auto flex flex-wrap items-end justify-between gap-2 border-t border-stone-200/60 pt-3">
                      <span className="text-xs font-semibold text-brand-700">{isSelected ? 'En el panel de trabajo' : 'Trabajar pedido'}</span>
                      <span className="text-[15px] font-bold tabular-nums text-ink">{formatCurrency(Number(order.subtotal))}</span>
                    </div>
                  </button>;
                })}
              </div>
            </div>
          </Card>

          <Card className="min-w-0" data-testid="deliveries-alerts-panel">
            <button type="button" aria-expanded={showAlerts} onClick={() => setShowAlerts(!showAlerts)}
              className="flex min-h-11 w-full items-start justify-between gap-3 rounded-xl text-left focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100">
              <div>
                <h2 className="text-[15px] font-extrabold leading-tight tracking-tight text-ink sm:text-lg sm:font-semibold">Revisión operativa</h2>
                <p className="mt-1 text-[13px] leading-6 text-stone-500">{openAlertCount} alertas · {pendingInboxCount} ubicaciones por confirmar</p>
              </div>
              <Badge tone={criticalAlertCount > 0 ? 'warning' : 'neutral'}>{showAlerts ? 'Ocultar' : 'Ver pendientes'}</Badge>
            </button>
            {showAlerts ? <div className="mt-4 space-y-3 border-t border-stone-100 pt-4">
              {(operationalAlerts.data ?? []).slice(0, showAllAlerts ? undefined : 4).map(alert => <div key={alert.id} className="rounded-2xl border border-stone-200 p-3">
                <p className="break-words text-sm font-semibold text-ink">{alert.title}</p>
                {alert.message ? <p className="mt-1 break-words text-xs leading-5 text-stone-500">{alert.message}</p> : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {alert.status === 'OPEN' ? <Button size="sm" variant="secondary" disabled={!actionsReady || mutationPending || !user?.permissions.includes('orders.update')}
                    onClick={() => updateAlert.mutate({ alertId: alert.id, status: 'ACKNOWLEDGED' })}>Revisado</Button> : null}
                  <Button size="sm" variant="ghost" disabled={!actionsReady || mutationPending || !user?.permissions.includes('orders.update')}
                    onClick={() => updateAlert.mutate({ alertId: alert.id, status: 'RESOLVED' })}>Descartar</Button>
                </div>
              </div>)}
              {(operationalAlerts.data ?? []).length > 4 ? <Button variant="secondary" className="w-full" data-testid="deliveries-alerts-expand"
                aria-expanded={showAllAlerts} onClick={() => setShowAllAlerts(current => !current)}>
                {showAllAlerts ? 'Mostrar menos' : 'Mostrar todas (' + (operationalAlerts.data ?? []).length + ')'}
              </Button> : null}
              {pendingInboxCount > 0 ? <div className="rounded-2xl border border-stone-200 bg-stone-50 p-3">
                <p className="text-sm font-semibold text-ink">{pendingInboxCount} ubicaciones por confirmar</p>
                <p className="mt-1 text-xs leading-5 text-stone-500">Requieren revisión logística por el responsable. No modifican la tarifa ni la cuenta.</p>
              </div> : null}
              {openAlertCount + pendingInboxCount === 0 && !operationalAlerts.isError && !deliveryLocationInbox.isError ? <p className="text-sm text-stone-500">No hay pendientes en la última consulta.</p> : null}
            </div> : null}
          </Card>
        </div>

        <Card className="flex min-w-0 flex-col xl:sticky xl:top-24 xl:self-start" data-testid="deliveries-detail">
          {!selectedOrder ? <div className="flex min-h-[20rem] items-center">
            <EmptyState title="Selecciona un domicilio" description="El pedido, su reparto y la cuenta aparecerán aquí para trabajar sin salir de la bandeja." icon={<Bike className="h-10 w-10" />} />
          </div> : <>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-100 pb-4">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-stone-500">Pedido en trabajo</p>
                <h2 className="mt-1 break-all text-lg font-semibold lg:text-[1.12rem]">{selectedOrder.number}</h2>
              </div>
              <Badge tone={selectedOrder.deliveryWorkflowStatus === 'ISSUE' ? 'warning' : selectedOrder.deliveryWorkflowStatus === 'IN_TRANSIT' ? 'success' : 'neutral'}>
                {selectedOrder.deliveryWorkflowStatus ? workflowLabels[selectedOrder.deliveryWorkflowStatus] : 'Pendiente'}
              </Badge>
            </div>

            <section className="mt-5 space-y-3" aria-label="Cliente y entrega">
              <div className="rounded-2xl border border-stone-200 bg-stone-50/60 p-4">
                <p className="break-words text-[15px] font-bold text-ink">{selectedOrder.customerName || 'Sin nombre'}</p>
                <p className="mt-1 break-words text-sm text-stone-600">{selectedOrder.customerPhone || 'Sin teléfono'}</p>
                <h3 className="mt-4 text-xs font-semibold text-stone-500">Dirección de entrega</h3>
                <p className="mt-1 whitespace-pre-line break-words text-sm font-semibold leading-6 text-ink [overflow-wrap:anywhere]">{selectedOrder.deliveryAddressNormalized || selectedOrder.deliveryReference || 'Sin dirección registrada'}</p>
                {selectedOrder.deliveryAddressNormalized && selectedOrder.deliveryReference && selectedOrder.deliveryReference !== selectedOrder.deliveryAddressNormalized ? <p className="mt-2 whitespace-pre-line break-words text-sm text-stone-600">Referencia: {selectedOrder.deliveryReference}</p> : null}
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-1 text-xs">
                <div><dt className="text-stone-500">Zona</dt><dd className="mt-1 break-words font-semibold text-ink">{selectedOrder.deliveryZoneLabel || '—'}</dd></div>
                <div><dt className="text-stone-500">Distancia</dt><dd className="mt-1 font-semibold text-ink">{selectedOrder.deliveryDistanceKm != null ? Number(selectedOrder.deliveryDistanceKm).toFixed(1) + ' km' : '—'}</dd></div>
                <div><dt className="text-stone-500">Ubicación</dt><dd className="mt-1 font-semibold text-ink">{selectedContact?.mapHref ? mapTitles[selectedContact.mapSource] : 'Pendiente'}</dd></div>
                <div><dt className="text-stone-500">Actualizado</dt><dd className="mt-1 font-semibold text-ink">{formatDateTime(selectedOrder.updatedAt)}</dd></div>
              </dl>
            </section>

            <section className="mt-5 border-t border-stone-100 pt-5" aria-label="Productos del pedido">
              <h3 className="text-[13px] font-semibold text-stone-600">Pedido para entregar</h3>
              <ul className="mt-3 space-y-2">
                {(selectedOrder.items ?? []).map((item, index) => <li key={item.productId + '-' + index} className="flex gap-3 rounded-2xl border border-stone-200/80 bg-white p-3 shadow-sm">
                  <span className="flex h-9 min-w-9 shrink-0 items-center justify-center rounded-xl border border-stone-200 bg-stone-50 px-2 text-[13px] font-bold tabular-nums text-ink">{String(item.quantity)} ×</span>
                  <div className="min-w-0"><p className="break-words text-[13px] font-bold text-ink">{item.product.name}</p>
                    {item.notes ? <p className="mt-1 whitespace-pre-line break-words text-xs leading-5 text-stone-500">{item.notes}</p> : null}</div>
                </li>)}
                {!selectedOrder.items?.length ? <li className="text-sm text-stone-500">Sin productos informados. Confirma el pedido antes de salir.</li> : null}
              </ul>
              {selectedOrder.notes ? <p className="mt-3 whitespace-pre-line break-words rounded-2xl bg-stone-50 p-3 text-sm leading-6 text-stone-600">Indicaciones: {selectedOrder.notes}</p> : null}
              <div className="mt-4 flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-brand-200/60 bg-brand-50/40 p-5">
                <div><p className="text-xs font-semibold text-stone-500">Total del pedido</p><p className="mt-2 text-xl font-extrabold tabular-nums text-brand-700">{formatCurrency(selectedOrder.subtotal)}</p></div>
                <p className="text-xs text-stone-500">Domicilio incluido: {formatCurrency(selectedOrder.deliveryFee)}</p>
              </div>
            </section>

            <section className="mt-5 space-y-4 border-t border-stone-100 pt-5" aria-label="Coordinar reparto">
              <div>
                <h3 className="text-[13px] font-semibold text-stone-600">Reparto</h3>
                <p className="mt-1 text-sm font-semibold text-ink">Responsable actual: {selectedOrder.assignedRider?.fullName ?? 'Sin asignar'}</p>
              </div>
              <div>
                <label htmlFor="delivery-rider" className="mb-2 block text-xs font-semibold text-stone-500">Asignar repartidor</label>
                <div className="flex flex-wrap items-end gap-2" data-testid="deliveries-rider-select">
                  <Select id="delivery-rider" className="min-w-0 flex-1"
                    disabled={!canAssign || !actionsReady || mutationPending || users.isLoading || users.isError}
                    value={riderSelection[selectedOrder.id] ?? selectedOrder.assignedRiderId ?? ''}
                    onChange={event => setRiderSelection(current => ({ ...current, [selectedOrder.id]: event.target.value }))}>
                    <option value="">Sin asignar</option>
                    {riders.map(rider => <option key={rider.id} value={rider.id}>{rider.fullName}</option>)}
                  </Select>
                  <Button size="sm" data-testid="deliveries-assign-button"
                    disabled={!canAssign || !actionsReady || mutationPending || users.isLoading || users.isError || !(riderSelection[selectedOrder.id] ?? selectedOrder.assignedRiderId) || (riderSelection[selectedOrder.id] ?? selectedOrder.assignedRiderId) === selectedOrder.assignedRiderId}
                    onClick={() => assignRider.mutate({ orderId: selectedOrder.id, riderId: riderSelection[selectedOrder.id] ?? selectedOrder.assignedRiderId ?? '' })}>
                    {assignRider.isPending ? 'Asignando…' : 'Asignar'}
                  </Button>
                </div>
                {!canAssign ? <p className="mt-2 text-xs text-stone-500">Necesitas el permiso delivery.assign para asignar.</p> : null}
                {canAssign && users.isSuccess && !riders.length ? <p className="mt-2 text-xs text-stone-500">No hay repartidores activos disponibles. Consulta al responsable del turno.</p> : null}
                {users.isError ? <div className="mt-3"><StatusBanner tone="warning" title="Repartidores no disponibles" description="No se pudo consultar la lista de repartidores activos."
                  action={<Button variant="secondary" disabled={users.isFetching || !online} onClick={() => { void users.refetch(); }}>Reintentar repartidores</Button>} /></div> : null}
              </div>
              {selectedOrder.deliveryIssues[0] ? <div className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /><p className="break-words">{selectedOrder.deliveryIssues[0].summary}</p>
              </div> : null}
              <p className="text-xs leading-5 text-stone-500">Entregar no registra un pago. La salida requiere confirmación de cocina.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {selectedContact?.mapHref ? <Button asChild variant="secondary" className="min-w-0 px-3">
                  <a href={selectedContact.mapHref} title={mapTitles[selectedContact.mapSource]} target="_blank" rel="noreferrer"><MapPinned className="h-4 w-4" />Mapa</a>
                </Button> : null}
                <Button variant="secondary" className="min-w-0 px-3" data-testid="deliveries-confirm-assignment"
                  disabled={!actionsReady || mutationPending || (!canClaimSelected && (!canOperateSelected || !selectedOrder.assignedRiderId || selectedOrder.deliveryWorkflowStatus !== 'PENDING_ASSIGNMENT'))}
                  onClick={() => updateWorkflow.mutate({ orderId: selectedOrder.id, workflowStatus: 'ASSIGNED' })}>
                  <UserRound className="h-4 w-4" />{canClaimSelected ? 'Tomar entrega' : selectedOrder.deliveryWorkflowStatus === 'ASSIGNED' ? 'Asignación confirmada' : 'Confirmar asignación'}
                </Button>
                <Button variant="secondary" className="min-w-0 px-3"
                  disabled={!canOperateSelected || !actionsReady || mutationPending || !selectedOrder.assignedRiderId || !isDeliveryOrderReady(selectedOrder) || !['ASSIGNED', 'ISSUE'].includes(selectedOrder.deliveryWorkflowStatus ?? '')}
                  onClick={() => updateWorkflow.mutate({ orderId: selectedOrder.id, workflowStatus: 'IN_TRANSIT' })}><Navigation className="h-4 w-4" />En camino</Button>
                <Button className="min-w-0 px-3" data-testid="deliveries-delivered-button"
                  disabled={!canOperateSelected || !actionsReady || mutationPending || !selectedOrder.assignedRiderId || selectedOrder.deliveryWorkflowStatus !== 'IN_TRANSIT'}
                  onClick={() => setDeliveryConfirmation(selectedSnapshot)}><CheckCircle2 className="h-4 w-4" />Entregado</Button>
                <Button variant="secondary" className="min-w-0 px-3 text-red-600" data-testid="deliveries-incident-button"
                  disabled={!canOperateSelected || !actionsReady || mutationPending || !selectedOrder.assignedRiderId}
                  onClick={() => updateWorkflow.mutate({ orderId: selectedOrder.id, workflowStatus: 'ISSUE', issueType: 'ROUTE_INCIDENT', notes: 'Novedad desde panel.' })}><TriangleAlert className="h-4 w-4" />Novedad</Button>
              </div>
              {deliveryConfirmation === selectedSnapshot && selectedOrder.deliveryWorkflowStatus === 'IN_TRANSIT' ? <div role="group" aria-label="Confirmar entrega" className="rounded-2xl border border-brand-200 bg-brand-50 p-4">
                <p className="text-sm font-semibold text-ink">¿Confirmas la entrega de {selectedOrder.number} al cliente?</p>
                <p className="mt-1 text-xs leading-5 text-stone-600">Esta acción solo cambia el estado del reparto, no confirma el pago.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button disabled={!canOperateSelected || !actionsReady || mutationPending} onClick={() => {
                    setDeliveryConfirmation(null);
                    updateWorkflow.mutate({ orderId: selectedOrder.id, workflowStatus: 'DELIVERED' });
                  }}>Confirmar entrega</Button>
                  <Button variant="secondary" onClick={() => setDeliveryConfirmation(null)}>Cancelar</Button>
                </div>
              </div> : null}
              {!canUpdate ? <p className="text-xs text-stone-500">Necesitas el permiso delivery.update para actualizar el reparto.</p> : null}
            </section>

              <div className="mt-5 rounded-2xl border border-stone-200 bg-stone-50/70 p-4" data-testid="deliveries-receipt-panel">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-[10px] font-black uppercase tracking-[0.14em] text-stone-400">Cuenta de domicilio</p>
                    {receiptStatus.data && !receiptStatus.isError ? (
                      <>
                        <p className="mt-1 text-[12px] font-black text-ink" data-testid="deliveries-receipt-version">
                          Cuenta vigente: versión {receiptStatus.data.version}
                          <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[9px] font-black uppercase tracking-[0.08em] text-emerald-700">
                            Vigente
                          </span>
                          <span
                            className={`ml-1.5 rounded-full px-2 py-0.5 text-[9px] font-black uppercase tracking-[0.08em] ${receiptSendStatusTone[receiptStatus.data.sendStatus]}`}
                            data-testid="deliveries-receipt-send-status"
                          >
                            {receiptSendStatusLabels[receiptStatus.data.sendStatus]}
                          </span>
                        </p>
                        <p className="mt-0.5 text-[11px] font-semibold text-stone-500">
                          Total vigente {formatCurrency(receiptStatus.data.total)} · Última actualización{' '}
                          {formatDateTime(receiptStatus.data.lastGeneratedAt)}
                        </p>
                      </>
                    ) : (
                      <p className="mt-1 text-[11px] font-semibold text-stone-400">
                        {receiptStatus.isLoading ? 'Cargando estado de la cuenta…' : 'Estado de cuenta no disponible.'}
                      </p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="shrink-0 justify-center text-[11px]"
                    onClick={() => openCurrentReceipt.mutate(selectedOrder.id)}
                    disabled={openCurrentReceipt.isPending || !online}
                    data-testid="deliveries-receipt-view"
                  >
                    <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                    Ver cuenta vigente
                  </Button>
                </div>
                {receiptStatus.isError ? <div className="mt-3"><StatusBanner tone="warning" title="Estado de cuenta no disponible" description="No se pudo confirmar la versión vigente."
                  action={<Button variant="secondary" disabled={receiptStatus.isFetching || !online} onClick={() => { void receiptStatus.refetch(); }}>Reintentar cuenta</Button>} /></div> : null}
                <details className="mt-3 rounded-xl border border-stone-200 bg-white p-3">
                  <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold text-ink focus-visible:ring-4 focus-visible:ring-brand-100">Historial de versiones de la cuenta</summary>
                  {receiptHistory.isLoading ? <p role="status" className="py-3 text-sm text-stone-600">Cargando historial…</p> : null}
                  {receiptHistory.isError ? <StatusBanner tone="warning" title="No pudimos consultar el historial" description="No se muestran versiones sin confirmar."
                    action={<Button variant="secondary" disabled={receiptHistory.isFetching || !online} onClick={() => { void receiptHistory.refetch(); }}>Reintentar historial</Button>} /> : null}
                  {receiptHistory.data && !receiptHistory.isError ? <ol className="divide-y divide-stone-100">
                    {receiptHistory.data.versions.map(version => <li key={version.version} className="space-y-1 py-3 text-sm">
                      <p className="font-bold text-ink">Versión {version.version} · {version.status === 'ACTIVE' ? 'Vigente' : 'Reemplazada'}</p>
                      <p className="break-words text-stone-700">{version.summary}</p>
                      <p className="text-xs text-stone-600">{formatDateTime(version.generatedAt)} · {version.newTotal == null ? 'Total no informado' : formatCurrency(version.newTotal)}</p>
                    </li>)}
                  </ol> : null}
                </details>
              </div>


            {isSofiaDeliveryOrder(selectedOrder) ? <div className="mt-4 flex flex-wrap items-center gap-2" data-testid="deliveries-detail-sofia-payment">
              <Badge tone="default" data-testid="deliveries-detail-sofia-chip">Sofía / WhatsApp</Badge>
              <span className={'rounded-full border px-2 py-1 text-xs font-semibold ' + sofiaPaymentStatusTone(selectedOrder.whatsappDeliveryOrder?.paymentStatus)} data-testid="deliveries-detail-sofia-payment-badge">{sofiaPaymentStatusLabel(selectedOrder.whatsappDeliveryOrder?.paymentStatus)}</span>
              <p className="w-full break-words text-xs text-stone-500">Origen: Sofía · WhatsApp · {sofiaPaymentSummary(selectedOrder)}{selectedOrder.whatsappDeliveryOrder?.orderReference ? ' · ' + selectedOrder.whatsappDeliveryOrder.orderReference : ''}</p>
            </div> : null}
              {isSofiaDeliveryOrder(selectedOrder) ? (
                <details className="mt-4 rounded-2xl border border-stone-200 bg-stone-50 p-4" data-testid="deliveries-sofia-payment-link-panel">
                  <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold text-ink focus-visible:ring-4 focus-visible:ring-brand-100">Origen Sofía e historial de pagos · Solo lectura</summary>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-stone-600">Evidencia histórica Sofía</p>
                      <p className="mt-1 break-words text-sm font-bold text-ink" data-testid="deliveries-sofia-payment-link-status">
                        {selectedOrder.whatsappDeliveryOrder?.orderReference
                          ? `${selectedOrder.whatsappDeliveryOrder.orderReference} · ${sofiaPaymentSummary(selectedOrder)}`
                          : `Sin referencia histórica · ${sofiaPaymentSummary(selectedOrder)}`}
                      </p>
                      <div className="mt-2 grid gap-1.5 break-words text-xs font-semibold text-stone-700 sm:grid-cols-2" data-testid="deliveries-sofia-origin-detail">
                        <span>Fuente: Sofía / WhatsApp</span>
                        <span>Total: {formatCurrency(Number(selectedOrder.subtotal))}</span>
                        <span>Provider: {selectedOrder.whatsappDeliveryOrder?.onlinePaymentProvider ?? 'Sin provider'}</span>
                        <span>Webhook: {selectedOrder.whatsappDeliveryOrder?.webhookEventCount ?? 0} evento(s)</span>
                        <span>Cliente: {selectedOrder.customerName || selectedOrder.whatsappDeliveryOrder?.customerNameSnapshot || 'Sin nombre'}</span>
                        <span>Teléfono: {selectedOrder.customerPhone || selectedOrder.whatsappDeliveryOrder?.customerPhoneSnapshot || 'Sin teléfono'}</span>
                      </div>
                      {selectedOrder.whatsappDeliveryOrder?.publicPaymentTokenExpiresAt ? (
                        <p className="mt-0.5 text-xs font-semibold text-stone-600">
                          Vence: {formatDateTime(selectedOrder.whatsappDeliveryOrder.publicPaymentTokenExpiresAt)}
                          {selectedOrder.whatsappDeliveryOrder.paymentLinkOpenCount
                            ? ` · ${selectedOrder.whatsappDeliveryOrder.paymentLinkOpenCount} apertura(s)`
                            : ''}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {selectedOrder.whatsappDeliveryOrder?.orderReference ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="justify-center text-[11px]"
                          onClick={() => {
                            const reference = selectedOrder.whatsappDeliveryOrder?.orderReference;
                            if (!reference) return;
                            void navigator.clipboard?.writeText(reference).then(
                              () => toast.success('Referencia copiada'),
                              () => toast.error('No se pudo copiar la referencia'),
                            );
                          }}
                          data-testid="deliveries-sofia-copy-reference"
                        >
                          <Copy className="mr-1.5 h-3.5 w-3.5" />
                          Copiar referencia
                        </Button>
                      ) : null}
                    </div>
                  </div>
                    <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3" data-testid="deliveries-sofia-payment-read-only">
                      <p className="text-[10px] font-black uppercase tracking-[0.14em] text-amber-700">Solo lectura</p>
                      <p className="mt-1 text-[11px] font-semibold leading-5 text-amber-900">
                        La creación de links y las transiciones del flujo de pago Sofía fueron retiradas. Este panel conserva únicamente evidencia histórica; los pagos productivos usan el checkout canónico.
                      </p>
                      {selectedOrder.whatsappDeliveryOrder?.manuallyVerifiedAt ? (
                        <p className="mt-2 text-[11px] font-bold text-emerald-700">
                          Verificado por {selectedOrder.whatsappDeliveryOrder.manuallyVerifiedBy?.fullName ?? 'operador'} · {formatDateTime(selectedOrder.whatsappDeliveryOrder.manuallyVerifiedAt)}
                        </p>
                      ) : null}
                    </div>
                    {selectedOrder.whatsappDeliveryOrder?.paymentEvents?.length ? (
                      <div className="mt-3 rounded-xl border border-stone-200 bg-white p-3" data-testid="deliveries-sofia-payment-events">
                        <p className="text-xs font-bold text-stone-600">Historial de pagos</p>
                        <div className="mt-2 space-y-2">
                          {selectedOrder.whatsappDeliveryOrder.paymentEvents.slice(0, 5).map((event) => (
                            <div key={event.id} className="rounded-lg bg-stone-50 px-3 py-2">
                              <p className="text-sm font-bold text-ink">
                                {event.previousStatus ? `${sofiaPaymentStatusLabel(event.previousStatus)} → ` : ''}{sofiaPaymentStatusLabel(event.newStatus)}
                                {event.paymentMethod ? ` · ${event.paymentMethod}` : ''}
                              </p>
                              <p className="mt-0.5 text-xs font-semibold text-stone-600">
                                {event.message ?? event.eventType} · {formatDateTime(event.createdAt)}
                                {event.actor?.fullName ? ` · ${event.actor.fullName}` : ''}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
	                </details>
	              ) : null}


          </>}
        </Card>
      </div>
    </div>
  );
}
