'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, CheckCircle2, CircleDashed, MapPinned, Plus, ReceiptText, ShieldAlert, Trash2, Users, UtensilsCrossed } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MetricCard } from '@/components/ui/metric-card';
import { StatStrip } from '@/components/ui/stat-strip';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBanner } from '@/components/ui/status-banner';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api';
import { formatCurrency, formatNumber } from '@/lib/format';
import { getOperationalOrderDisplayCode } from '@/lib/order-display';
import { matchesTableFilters, type TableFilter } from './table-filters';

type TableStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'PAYMENT_PENDING' | 'OUT_OF_SERVICE';

type DiningTable = {
  id: string;
  label: string;
  area: string | null;
  groupId?: string | null;
  groups?: Array<{ id: string; name: string; isActive: boolean }>;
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
  notes: string | null;
  orderTickets: Array<{
    id: string;
    number: string;
    status: string;
    type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'COUNTER';
    customerName: string | null;
    waiterNameSnapshot?: string | null;
    waiterAccessNameSnapshot?: string | null;
    assignedWaiter?: {
      id: string;
      fullName: string;
      accessName?: string | null;
    } | null;
    subtotal: number | string;
    items: Array<{
      id: string;
      quantity: number | string;
      product: {
        name: string;
      };
    }>;
  }>;
};

type TableForm = {
  label: string;
  area: string;
  groupId: string;
  capacity: string;
  status: 'FREE' | 'RESERVED' | 'OUT_OF_SERVICE';
  notes: string;
};

type TableGroup = {
  id: string;
  name: string;
  description: string | null;
  area: string | null;
  color: string | null;
  isActive: boolean;
  tables: Array<{ id: string; label: string; isActive: boolean; status: TableStatus }>;
  assignments: Array<{
    id: string;
    waiter: { id: string; fullName: string; accessName: string | null; isActive: boolean };
  }>;
};

type WaiterAssignment = {
  id: string;
  scope: 'GROUP' | 'TABLE';
  waiterId: string;
  tableGroupId?: string | null;
  tableId?: string | null;
  isActive: boolean;
  waiter: { id: string; fullName: string; accessName: string | null; isActive: boolean };
  table?: { id: string; label: string } | null;
  tableGroup?: { id: string; name: string } | null;
};

type UserSummary = {
  id: string;
  fullName: string;
  isActive: boolean;
  roles: Array<{ id: string; name: string }>;
};

const defaultForm: TableForm = {
  label: '',
  area: '',
  groupId: '',
  capacity: '4',
  status: 'FREE',
  notes: '',
};

const defaultGroupForm = {
  name: '',
  area: '',
  description: '',
  waiterId: '',
};

const defaultGroupEditForm = {
  name: '',
  area: '',
  description: '',
  color: '',
  waiterId: '',
  isActive: true,
};

export default function TablesPage() {
  const queryClient = useQueryClient();
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [form, setForm] = useState<TableForm>(defaultForm);
  const [groupForm, setGroupForm] = useState(defaultGroupForm);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupWaiterIds, setNewGroupWaiterIds] = useState<string[]>([]);
  const [editGroupWaiterIds, setEditGroupWaiterIds] = useState<string[]>([]);
  const [groupEditForm, setGroupEditForm] = useState(defaultGroupEditForm);
  const [groupEditTableIds, setGroupEditTableIds] = useState<string[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [search, setSearch] = useState('');
  const [directSearch, setDirectSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<TableFilter>('ALL');
  const editorRef = useRef<HTMLDivElement>(null);

  const focusEditor = () => {
    editorRef.current?.scrollIntoView({ block: 'start' });
    editorRef.current?.querySelector('input')?.focus({ preventScroll: true });
  };

  const tables = useQuery({
    queryKey: ['tables'],
    queryFn: () => apiFetch<DiningTable[]>('/tables'),
    refetchInterval: 4000,
  });
  const tableGroups = useQuery({
    queryKey: ['table-groups'],
    queryFn: () => apiFetch<TableGroup[]>('/table-groups'),
  });
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => apiFetch<UserSummary[]>('/users'),
  });
  const waiterAssignments = useQuery({
    queryKey: ['waiter-assignments'],
    queryFn: () => apiFetch<WaiterAssignment[]>('/waiter-assignments'),
  });

  const metrics = useMemo(() => {
    const data = tables.data ?? [];
    return {
      total: data.length,
      free: data.filter((table) => table.status === 'FREE' && table.isActive).length,
      occupied: data.filter((table) => ['OCCUPIED', 'PAYMENT_PENDING'].includes(table.status)).length,
      unavailable: data.filter((table) => !table.isActive || table.status === 'OUT_OF_SERVICE').length,
    };
  }, [tables.data]);

  const selectedTable = useMemo(
    () => (tables.data ?? []).find((table) => table.id === selectedTableId) ?? null,
    [tables.data, selectedTableId],
  );

  const orderedTables = useMemo(() => {
    const data = [...(tables.data ?? [])];
    return data.sort(compareTablesForMap);
  }, [tables.data]);
  const visibleTables = orderedTables.filter((table) => matchesTableFilters(table, search, statusFilter));

  const upsertTable = useMutation({
    mutationFn: () =>
      apiFetch(selectedTable ? `/tables/${selectedTable.id}` : '/tables', {
        method: selectedTable ? 'PATCH' : 'POST',
        body: JSON.stringify({
          label: form.label,
          area: form.area,
          groupId: selectedTable ? undefined : form.groupId || undefined,
          capacity: Number(form.capacity),
          status: form.status,
          notes: form.notes,
          isActive: true,
        }),
      }),
    onSuccess: async () => {
      toast.success(selectedTable ? 'Mesa actualizada correctamente' : 'Mesa creada correctamente');
      setSelectedTableId(null);
      setForm(defaultForm);
      await queryClient.invalidateQueries({ queryKey: ['tables'] });
      await queryClient.invalidateQueries({ queryKey: ['table-groups'] });
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos guardar la mesa. Revisa los datos e intenta de nuevo.'),
  });

  const startEdit = (table: DiningTable) => {
    setSelectedTableId(table.id);
    setForm({
      label: table.label,
      area: table.area ?? '',
      groupId: table.groupId ?? '',
      capacity: String(table.capacity),
      status:
        table.status === 'OCCUPIED' || table.status === 'PAYMENT_PENDING'
          ? 'FREE'
          : table.status,
      notes: table.notes ?? '',
    });
    focusEditor();
  };

  const activeGroups = useMemo(
    () => (tableGroups.data ?? []).filter((group) => group.isActive),
    [tableGroups.data],
  );

  const waiters = useMemo(
    () =>
      (users.data ?? []).filter(
        (user) => user.isActive && user.roles.some((role) => role.name === 'waiter'),
      ),
    [users.data],
  );

  const selectedGroup = useMemo(
    () => (tableGroups.data ?? []).find((group) => group.id === selectedGroupId) ?? activeGroups[0] ?? tableGroups.data?.[0] ?? null,
    [tableGroups.data, activeGroups, selectedGroupId],
  );

  useEffect(() => {
    if (!selectedGroup) {
      setGroupEditForm(defaultGroupEditForm);
      setGroupEditTableIds([]);
      setEditGroupWaiterIds([]);
      return;
    }

    setGroupEditForm({
      name: selectedGroup.name,
      area: selectedGroup.area ?? '',
      description: selectedGroup.description ?? '',
      color: selectedGroup.color ?? '',
      waiterId: selectedGroup.assignments[0]?.waiter.id ?? '',
      isActive: selectedGroup.isActive,
    });
    setGroupEditTableIds(selectedGroup.tables.map((table) => table.id));
    setEditGroupWaiterIds(selectedGroup.assignments.map((assignment) => assignment.waiter.id));
  }, [selectedGroup]);

  const activeTables = useMemo(
    () => orderedTables.filter((table) => table.isActive && table.status !== 'OUT_OF_SERVICE'),
    [orderedTables],
  );

  const activeDirectAssignmentsByTableId = useMemo(() => {
    const map = new Map<string, WaiterAssignment>();
    for (const assignment of waiterAssignments.data ?? []) {
      if (assignment.scope === 'TABLE' && assignment.isActive && assignment.tableId) {
        map.set(assignment.tableId, assignment);
      }
    }
    return map;
  }, [waiterAssignments.data]);

  const invalidateTableAssignmentData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['tables'] }),
      queryClient.invalidateQueries({ queryKey: ['table-groups'] }),
      queryClient.invalidateQueries({ queryKey: ['waiter-assignments'] }),
      queryClient.invalidateQueries({ queryKey: ['waiter-tables'] }),
      queryClient.invalidateQueries({ queryKey: ['active-orders'] }),
    ]);
  };

  const deleteSelectedTable = useMutation({
    mutationFn: async () => {
      if (!selectedTable) {
        throw new Error('Selecciona una mesa para eliminar.');
      }
      if (
        !window.confirm(
          `¿Eliminar ${selectedTable.label}? La mesa se eliminará de forma definitiva aunque tenga historial cerrado. Las comandas y ventas históricas se conservan sin mesa asociada.`,
        )
      ) {
        return { success: false };
      }
      return apiFetch(`/tables/${selectedTable.id}`, { method: 'DELETE' });
    },
    onSuccess: async (result) => {
      if (result && typeof result === 'object' && 'success' in result && !result.success) {
        return;
      }
      toast.success('Mesa eliminada correctamente');
      setSelectedTableId(null);
      setForm(defaultForm);
      await invalidateTableAssignmentData();
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos eliminar la mesa.'),
  });

  const deleteSelectedGroup = useMutation({
    mutationFn: async () => {
      if (!selectedGroup) {
        throw new Error('Selecciona un grupo para eliminar.');
      }
      if (
        !window.confirm(
          `¿Eliminar ${selectedGroup.name}? El grupo se eliminará de forma definitiva. Las mesas y sus demás grupos se conservan.`,
        )
      ) {
        return { success: false };
      }
      return apiFetch(`/table-groups/${selectedGroup.id}`, { method: 'DELETE' });
    },
    onSuccess: async (result) => {
      if (result && typeof result === 'object' && 'success' in result && !result.success) {
        return;
      }
      toast.success('Grupo eliminado de la operación');
      setSelectedGroupId('');
      setGroupEditForm(defaultGroupEditForm);
      setGroupEditTableIds([]);
      await invalidateTableAssignmentData();
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos eliminar el grupo.'),
  });

  const createGroup = useMutation({
    mutationFn: async () => {
      const group = await apiFetch<TableGroup>('/table-groups', {
        method: 'POST',
        body: JSON.stringify({
          name: groupForm.name,
          area: groupForm.area || undefined,
          description: groupForm.description || undefined,
          waiterIds: newGroupWaiterIds,
        }),
      });
      return group;
    },
    onSuccess: async (group) => {
      toast.success('Grupo de mesas creado correctamente');
      setGroupForm((current) => ({ ...current, name: '', area: '', description: '' }));
      setNewGroupWaiterIds([]);
      setShowCreateGroup(false);
      setSelectedGroupId(group.id);
      await invalidateTableAssignmentData();
    },
    onError: async (error) => {
      await invalidateTableAssignmentData();
      toast.error(error instanceof Error ? `Revisa los grupos antes de reintentar: ${error.message}` : 'Revisa los grupos antes de reintentar.');
    },
  });

  const assignWaiterToGroup = useMutation({
    mutationFn: () =>
      apiFetch(`/table-groups/${selectedGroup?.id}/participants`, {
        method: 'POST',
        body: JSON.stringify({ waiterId: groupForm.waiterId }),
      }),
    onSuccess: async () => {
      toast.success('Mesero incorporado al grupo');
      setGroupForm((current) => ({ ...current, waiterId: '' }));
      await invalidateTableAssignmentData();
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos asignar el mesero.'),
  });

  const updateSelectedGroup = useMutation({
    mutationFn: async () => {
      if (!selectedGroup) {
        throw new Error('Selecciona un grupo para editar.');
      }

      const updated = await apiFetch<TableGroup>(`/table-groups/${selectedGroup.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: groupEditForm.name,
          area: groupEditForm.area,
          description: groupEditForm.description,
          color: groupEditForm.color,
          isActive: groupEditForm.isActive,
          tableIds: groupEditTableIds,
          waiterIds: editGroupWaiterIds,
        }),
      });

      return updated;
    },
    onSuccess: async () => {
      toast.success('Grupo actualizado correctamente');
      await invalidateTableAssignmentData();
    },
    onError: async (error) => {
      await invalidateTableAssignmentData();
      toast.error(error instanceof Error ? error.message : 'No pudimos actualizar el grupo.');
    },
  });

  const assignTableDirectly = useMutation({
    mutationFn: ({ tableId, waiterId }: { tableId: string; waiterId: string }) => {
      const current = activeDirectAssignmentsByTableId.get(tableId);
      if (!waiterId) return current ? apiFetch(`/waiter-assignments/${current.id}?scope=TABLE`, { method: 'DELETE' }) : Promise.resolve(null);
      return apiFetch('/waiter-assignments', {
        method: 'POST',
        body: JSON.stringify({
          waiterId,
          scope: 'TABLE',
          tableId,
        }),
      });
    },
    onSuccess: async () => {
      toast.success('Asignación directa actualizada');
      await invalidateTableAssignmentData();
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos asignar la mesa.'),
  });

  return (
    <div className="min-w-0 space-y-2.5 p-3 sm:space-y-4 sm:p-6 lg:p-8" data-testid="tables-page">
      <header className="flex flex-col gap-3 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-2 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2 max-sm:hidden">
            <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-brand-900">Operación</p>
            <Badge tone="default">{metrics.occupied} con servicio</Badge>
          </div>
          <h1 className="text-[1.35rem] font-bold leading-tight tracking-tight text-ink sm:mt-2 sm:text-[1.66rem] lg:text-[1.86rem]">Mesas</h1>
          <p className="max-w-[62ch] text-[12.5px] leading-5.5 text-stone-600 max-sm:hidden sm:mt-1.5 lg:text-[13.5px] lg:leading-6">
            Gestiona mesas, estado y servicio en tiempo real.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button type="button" size="sm" className="h-11 max-sm:min-w-0 max-sm:px-3" onClick={() => { setSelectedTableId(null); setForm(defaultForm); focusEditor(); }}>
            <Plus className="h-4 w-4 sm:mr-2" aria-hidden="true" />
            Nueva mesa
          </Button>
        </div>
      </header>

      <nav aria-label="Navegación de mesas" className="flex flex-wrap gap-2 rounded-2xl border border-stone-200 bg-white p-2 max-sm:grid max-sm:grid-cols-3 max-sm:gap-1 max-sm:p-1">
        {[
          ['#tables-map', 'Salón y servicio'],
          ['#table-editor', 'Configurar mesa'],
          ['#table-groups', 'Grupos y responsables'],
        ].map(([href, label]) => (
          <a key={href} href={href} className="inline-flex min-h-11 items-center rounded-xl px-3 text-[13px] font-semibold text-ink transition hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 max-sm:justify-center max-sm:px-1 max-sm:text-center max-sm:text-xs max-sm:leading-tight">
            {label}
          </a>
        ))}
      </nav>

      {tables.isError ? (
        <div role="alert" className="space-y-3">
          <StatusBanner tone="danger" title="No pudimos actualizar las mesas" description="Los datos visibles pueden estar desactualizados. Reintenta antes de operar." />
          <Button type="button" variant="secondary" disabled={tables.isFetching} onClick={() => { void tables.refetch(); }}>Reintentar mesas</Button>
        </div>
      ) : null}

      {!tables.isLoading && !tables.isError && !metrics.total ? (
        <StatusBanner
          tone="info"
          title="Todavía no hay mesas configuradas"
          description="Cuando tengas mesas configuradas, las vas a ver acá listas para operar."
        />
      ) : null}

      <StatStrip
        className="sm:hidden"
        label="Resumen del salón"
        items={[
          { label: 'Total', value: formatNumber(metrics.total), tone: 'neutral' },
          { label: 'Disponibles', value: formatNumber(metrics.free), tone: 'success' },
          { label: 'Ocupadas', value: formatNumber(metrics.occupied), tone: 'brand' },
          { label: 'Fuera de servicio', value: formatNumber(metrics.unavailable), tone: 'danger' },
        ]}
      />

      <div className="hidden grid-cols-2 gap-2 sm:grid lg:grid-cols-4">
        <MetricCard compact className="min-w-0 [&_p:first-child]:whitespace-normal" label="Total" value={formatNumber(metrics.total)} icon={<Armchair className="h-5 w-5" />} />
        <MetricCard compact className="min-w-0 [&_p:first-child]:whitespace-normal" label="Disponibles" value={formatNumber(metrics.free)} accent="success" icon={<CheckCircle2 className="h-5 w-5" />} />
        <MetricCard compact className="min-w-0 [&_p:first-child]:whitespace-normal" label="Ocupadas" value={formatNumber(metrics.occupied)} accent="brand" icon={<CircleDashed className="h-5 w-5" />} />
        <MetricCard compact className="min-w-0 [&_p:first-child]:whitespace-normal" label="Fuera de servicio" value={formatNumber(metrics.unavailable)} accent="danger" icon={<ShieldAlert className="h-5 w-5" />} />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card id="tables-map" className="min-w-0 scroll-mt-24 overflow-hidden p-0 md:p-0">
          <div className="border-b border-stone-200 bg-gradient-to-r from-brand-50/60 via-white to-white p-4 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-2 max-sm:p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 max-sm:col-start-1 max-sm:row-start-1">
              <div>
                <h2 className="text-base font-extrabold text-ink">Salón y servicio</h2>
                <p className="mt-1 text-[12px] text-stone-600 max-sm:hidden">Estado, comanda y responsable de cada mesa.</p>
              </div>
              <Badge tone="neutral" className="max-sm:hidden">{metrics.total} configuradas</Badge>
            </div>
            <div className="mt-3 grid gap-3 max-sm:col-span-2 max-sm:row-start-2 max-sm:mt-0 max-sm:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] max-sm:gap-2 max-sm:[&_label]:space-y-1 sm:grid-cols-[minmax(0,1fr)_190px]">
              <Field label="Buscar mesa o zona">
                <Input type="search" className="max-sm:px-2.5" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nombre, área o grupo" />
              </Field>
              <Field label="Estado de mesa">
                <Select className="max-sm:pl-2 max-sm:pr-6 max-sm:text-xs" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as TableFilter)}>
                  <option value="ALL">Todos los estados</option>
                  <option value="FREE">Libres</option>
                  <option value="OCCUPIED">Ocupadas</option>
                  <option value="PAYMENT_PENDING">Pago pendiente</option>
                  <option value="RESERVED">Reservadas</option>
                  <option value="UNAVAILABLE">Fuera de servicio</option>
                </Select>
              </Field>
            </div>
            <div className={`flex flex-wrap items-center gap-2 sm:mt-3 sm:justify-between ${search || statusFilter !== 'ALL' ? 'max-sm:col-span-2 max-sm:row-start-3 max-sm:justify-between' : 'max-sm:col-start-2 max-sm:row-start-1 max-sm:justify-end'}`}>
              <p role="status" className="text-[12px] text-stone-600">{tables.isLoading ? 'Cargando mesas...' : `${visibleTables.length} de ${metrics.total} mesas`}</p>
              {search || statusFilter !== 'ALL' ? <Button type="button" variant="ghost" size="sm" className="h-11" onClick={() => { setSearch(''); setStatusFilter('ALL'); }}>Limpiar filtros</Button> : null}
            </div>
          </div>

          <div className="grid items-start gap-3 p-3 max-sm:p-2 sm:grid-cols-2 2xl:grid-cols-3">
            {tables.isLoading
              ? Array.from({ length: 4 }).map((_, index) => (
                  <Skeleton key={index} className="h-48 rounded-2xl" />
                ))
              : null}

            {!tables.isLoading && !tables.isError && !visibleTables.length ? (
              <div className="sm:col-span-2 2xl:col-span-3">
                <EmptyState
                  title={metrics.total ? 'Sin mesas para estos filtros' : 'No hay mesas todavía'}
                  description={metrics.total ? 'Prueba otro nombre o limpia los filtros para ver todo el salón.' : 'Registra una mesa desde Configurar mesa para comenzar.'}
                />
              </div>
            ) : null}

            {visibleTables.map((table) => {
              const activeOrder = table.orderTickets[0] ?? null;
              const visual = getTableVisual(table.status, table.isActive);
              const previewItems = activeOrder?.items.slice(0, 2) ?? [];
              const remainingItems = Math.max((activeOrder?.items.length ?? 0) - previewItems.length, 0);
              const compactNote = table.notes?.trim();
              const waiterName = activeOrder?.waiterNameSnapshot ?? activeOrder?.assignedWaiter?.fullName ?? null;

              return (
                <div
                  key={table.id}
                  className={`flex min-w-0 flex-col overflow-hidden rounded-2xl border transition ${selectedTableId === table.id ? 'border-brand-300 bg-brand-50/40 ring-1 ring-brand-200' : 'border-stone-200 bg-white'} ${!table.isActive ? 'opacity-80' : ''}`}
                  data-testid={`table-card-${table.label.toLowerCase().replace(/\s+/g, '-')}`}
                >
                  <div className="h-1 w-full" style={{ backgroundColor: selectedTableId === table.id ? undefined : table.group?.color ?? (table.isActive ? '#e7e5e4' : '#fca5a5') }} />
                  {selectedTableId === table.id ? <div className="h-1 w-full bg-brand-500 -mt-1" /> : null}
                  <div className="flex flex-1 flex-col p-3 max-sm:p-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-1.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 max-sm:gap-1">
                          <h3 className="break-words text-[1rem] font-bold leading-tight text-ink">{table.label}</h3>
                          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-stone-600 max-sm:px-1.5 max-sm:py-0.5">
                            <MapPinned className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{(tableGroups.data ?? []).filter((group) => group.tables.some((entry) => entry.id === table.id)).map((group) => group.name).join(', ') || table.area || 'Sin zona'}</span>
                          </span>
                        </div>
                        {compactNote ? (
                          <p className="mt-1 break-words text-[12px] leading-4 text-stone-600">{compactNote}</p>
                        ) : null}
                      </div>
                      <Badge tone={visual.tone} className="mt-0.5 shrink-0 self-start gap-1.5 px-2.5 py-1 text-[10px] max-sm:max-w-[6.5rem] max-sm:justify-self-end max-sm:px-1.5 max-sm:py-0.5">
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${visual.dot}`} aria-hidden="true" />
                        {visual.label}
                      </Badge>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2 border-y border-stone-100 py-2 max-sm:mt-2 max-sm:py-1.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-stone-500">
                          <Users className="h-4 w-4" />
                          <span className="text-[10px] font-semibold uppercase tracking-[0.12em]">Capacidad</span>
                        </div>
                        <p className="mt-1 text-[12px] font-semibold leading-4.5 text-ink">
                          {formatNumber(table.capacity)} personas
                        </p>
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-stone-500">
                          <ReceiptText className="h-4 w-4" />
                          <span className="text-[10px] font-semibold uppercase tracking-[0.12em]">Comanda</span>
                        </div>
                        <p className="mt-1 truncate text-[12px] font-semibold leading-4.5 text-ink">
                          {activeOrder ? getOperationalOrderDisplayCode(activeOrder.type) : 'Sin abrir'}
                        </p>
                      </div>
                    </div>

                    {activeOrder ? (
                      <div className="mt-3 flex flex-1 flex-col rounded-[1.1rem] border border-brand-100 bg-brand-50/30 p-3 max-sm:mt-2 max-sm:p-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 max-sm:hidden">
                              <p className="truncate text-[12px] font-semibold text-ink">
                                {getOperationalOrderDisplayCode(activeOrder.type)}
                              </p>
                              <span className={getOrderTypeVisual(activeOrder.type)}>
                                {getOrderTypeLabel(activeOrder.type)}
                              </span>
                            </div>
                            <p className="mt-0.5 break-words text-[12px] leading-4 text-stone-600">
                              {activeOrder.customerName ?? 'Cliente sin nombre'} · {translateOrderStatus(activeOrder.status)}
                            </p>
                            <p className="mt-0.5 break-words text-[12px] leading-4 text-stone-600">
                              Mesero: {waiterName ?? 'Sin asignar'}
                            </p>
                          </div>
                          <Badge tone="info" className="max-sm:hidden">Activa</Badge>
                        </div>
                        <div className="mt-2 flex-1 space-y-1.5">
                          {previewItems.map((item) => (
                            <div key={item.id} className="flex items-center justify-between gap-2 rounded-xl border border-white/80 bg-white px-2.5 py-1.5 text-[11px]">
                              <span className="min-w-0 break-words text-stone-700">{item.product.name}</span>
                              <span className="shrink-0 font-semibold text-ink">x{formatNumber(item.quantity)}</span>
                            </div>
                          ))}
                          {remainingItems ? (
                            <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-stone-400">
                              + {remainingItems} ítems más en la comanda
                            </p>
                          ) : null}
                        </div>
                        <p className="numeric-tabular mt-2 whitespace-nowrap text-right text-[12px] font-semibold text-ink">{formatCurrency(activeOrder.subtotal)}</p>
                      </div>
                    ) : (
                      <div className="mt-2 flex items-center gap-2 rounded-xl bg-stone-50 px-2.5 py-2">
                        <UtensilsCrossed className="h-4 w-4 shrink-0 text-stone-400" aria-hidden="true" />
                        <p className="min-w-0 text-[11.5px] leading-4 text-stone-600">
                          <span className="font-semibold text-stone-700">Sin comanda activa</span>
                          {' · '}
                          {table.isActive && table.status !== 'OUT_OF_SERVICE' ? 'Lista para abrir servicio.' : 'No disponible para abrir servicio.'}
                        </p>
                      </div>
                    )}

                    <div className="mt-3 grid grid-cols-2 gap-2 max-sm:mt-2">
                      <Button type="button" variant="secondary" size="sm" aria-label={`Editar mesa ${table.label}`} onClick={() => startEdit(table)} className="h-11 w-full min-w-0 px-2 sm:h-11">
                        Editar
                      </Button>
                      {table.isActive && table.status !== 'OUT_OF_SERVICE' ? (
                        <Button asChild type="button" size="sm" className="h-11 w-full min-w-0 whitespace-normal px-2 leading-4 sm:h-11">
                          <Link href={`/pos?tableId=${table.id}`} aria-label={`${activeOrder ? 'Retomar' : 'Abrir'} comanda de ${table.label}`}>
                            {activeOrder ? 'Retomar comanda' : 'Abrir comanda'}
                          </Link>
                        </Button>
                      ) : (
                        <Button type="button" size="sm" className="h-11 w-full min-w-0 whitespace-normal px-2 leading-4 sm:h-11" disabled>
                          {activeOrder ? 'Retomar comanda' : 'Abrir comanda'}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <div ref={editorRef} id="table-editor" className="min-w-0 scroll-mt-24">
        <Card>
          <div className="rounded-2xl border border-brand-100 bg-gradient-to-br from-brand-50 via-white to-stone-50 p-3">
            <h2 className="text-[15px] font-extrabold text-ink">
              {selectedTable ? `Editar ${selectedTable.label}` : 'Registrar nueva mesa'}
            </h2>
            <p className="mt-1 hidden text-sm leading-5 text-stone-600 sm:block">
              Mantén el salón ordenado para que cada pedido abierto tenga una ubicación clara.
            </p>
          </div>

          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              upsertTable.mutate();
            }}
          >
            <Field label="Nombre visible" required>
              <Input value={form.label} onChange={(event) => setForm((current) => ({ ...current, label: event.target.value }))} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Zona o área">
                <Input value={form.area} onChange={(event) => setForm((current) => ({ ...current, area: event.target.value }))} />
              </Field>
              <Field label="Capacidad" hint="Número estimado de personas.">
                <Input
                  type="number"
                  value={form.capacity}
                  onChange={(event) => setForm((current) => ({ ...current, capacity: event.target.value }))}
                />
              </Field>
            </div>
            <Field label="Estado inicial">
              <Select value={form.status} onChange={(event) => setForm((current) => ({ ...current, status: event.target.value as TableForm['status'] }))}>
                <option value="FREE">Libre</option>
                <option value="RESERVED">Reservada</option>
                <option value="OUT_OF_SERVICE">Fuera de servicio</option>
              </Select>
            </Field>
            {selectedTable ? (
              <Field label="Grupos de mesas" hint="Administra las relaciones independientes en Grupos y responsables.">
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 p-3">
                  {(tableGroups.data ?? []).filter((group) => group.tables.some((table) => table.id === selectedTable.id)).map((group) => <Badge key={group.id} tone="neutral">{group.name}</Badge>)}
                  <a href="#table-groups" className="text-sm font-semibold text-brand-700 underline">Administrar grupos</a>
                </div>
              </Field>
            ) : (
            <Field label="Grupo de mesas" hint="Opcional. Define el responsable desde Grupos de mesas.">
              <Select value={form.groupId} onChange={(event) => setForm((current) => ({ ...current, groupId: event.target.value }))}>
                <option value="">Sin grupo</option>
                {activeGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </Select>
            </Field>
            )}
            <Field label="Notas internas" hint="Opcional. Útil para restricciones o referencias del salón.">
              <Textarea value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} className="min-h-20" />
            </Field>
            <Button
              type="submit"
              className="w-full"
              disabled={!form.label.trim() || Number(form.capacity) <= 0 || upsertTable.isPending}
            >
              {upsertTable.isPending ? 'Guardando mesa...' : selectedTable ? 'Guardar cambios de la mesa' : 'Crear mesa'}
            </Button>
            {selectedTable ? (
              <Button type="button" variant="ghost" className="w-full" onClick={() => { setSelectedTableId(null); setForm(defaultForm); }}>Cancelar edición</Button>
            ) : null}
            {selectedTable ? (
              <Button
                type="button"
                variant="secondary"
                className="w-full border-red-200 text-red-700 hover:bg-red-50"
                disabled={deleteSelectedTable.isPending}
                onClick={() => deleteSelectedTable.mutate()}
                data-testid="table-delete-button"
              >
                <Trash2 className="h-4 w-4" />
                {deleteSelectedTable.isPending ? 'Eliminando...' : 'Eliminar mesa'}
              </Button>
            ) : null}
          </form>
        </Card>
        </div>
      </div>

      <Card id="table-groups" data-testid="admin-table-groups" className="min-w-0 scroll-mt-24 overflow-hidden p-0 md:p-0">
        <div>
          <div className="border-b border-stone-200 bg-gradient-to-r from-brand-50/60 via-white to-white p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-[15px] font-extrabold text-ink">Grupos de mesas</h2>
                <p className="mt-1 hidden text-sm leading-5 text-stone-600 sm:block">
                  Agrupa salón, exterior o auxiliares y asigna un responsable operativo.
                </p>
              </div>
              <Badge tone="info">{activeGroups.length} activos</Badge>
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {tableGroups.isLoading ? (
                Array.from({ length: 2 }).map((_, index) => <Skeleton key={index} className="h-32 rounded-[1.4rem]" />)
              ) : null}

              {!tableGroups.isLoading && !(tableGroups.data ?? []).length ? (
                <div className="md:col-span-2">
                  <EmptyState
                    title="Sin grupos configurados"
                    description="Crea un grupo para asignar mesas y meseros responsables."
                  />
                </div>
              ) : null}

              {(tableGroups.data ?? []).map((group) => {
                const assignedWaiter = group.assignments[0]?.waiter ?? null;
                return (
                  <button
                    key={group.id}
                    type="button"
                    data-testid={`table-group-${group.name.toLowerCase().replace(/\s+/g, '-')}`}
                    onClick={() => setSelectedGroupId(group.id)}
                    aria-pressed={selectedGroup?.id === group.id}
                    className={`min-w-0 rounded-2xl border p-3 text-left transition border-l-[4px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                      selectedGroup?.id === group.id
                        ? 'border-brand-300 bg-brand-50/50 ring-1 ring-brand-200'
                        : 'border-stone-200 bg-white hover:border-brand-200'
                    }`}
                    style={{ borderLeftColor: selectedGroup?.id === group.id ? undefined : (group.color ?? undefined) }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-bold text-ink">{group.name}</p>
                        <p className="mt-1 truncate text-[12px] text-stone-500">{group.area ?? 'Sin área'}</p>
                      </div>
                      <Badge tone={!group.isActive ? 'neutral' : assignedWaiter ? 'success' : 'warning'}>
                        {!group.isActive ? 'Inactivo' : assignedWaiter ? 'Asignado' : 'Sin asignar'}
                      </Badge>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
                      <div className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2">
                        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-stone-400">Mesas</p>
                        <p className="mt-0.5 font-semibold text-ink">{group.tables.length}</p>
                      </div>
                      <div className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2">
                        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-stone-400">Responsable</p>
                        <p className="mt-0.5 font-semibold text-ink">{group.assignments.length ? group.assignments.map((assignment) => assignment.waiter.fullName).join(', ') : 'Sin asignar'}</p>
                      </div>
                    </div>
                    <p className="mt-2 break-words text-[12px] leading-5 text-stone-600">
                      {group.tables.map((table) => table.label).join(', ') || 'Aún no tiene mesas.'}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3 p-3 sm:p-4" data-testid="admin-assign-waiter-to-group">
            <div>
              <h3 className="text-base font-semibold text-ink">Administrar grupos y responsables</h3>
              <p className="mt-1 text-xs leading-5 text-stone-600">
                Admin configura. Mesero opera solo sus mesas cuando hay asignaciones activas.
              </p>
            </div>
            <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50/50 p-3" data-testid="group-admin-toolbar">
              <div className="w-full min-w-0 sm:w-[min(100%,18rem)]">
                <Field label="Grupo seleccionado">
                  <Select aria-label="Grupo seleccionado" className="h-10" value={selectedGroup?.id ?? ''} onChange={(event) => setSelectedGroupId(event.target.value)} disabled={!tableGroups.data?.length || updateSelectedGroup.isPending || deleteSelectedGroup.isPending}>
                    {!tableGroups.data?.length ? <option value="">Sin grupos</option> : null}
                    {(tableGroups.data ?? []).map((group) => <option key={group.id} value={group.id}>{group.name}{group.isActive ? '' : ' (Inactivo)'}</option>)}
                  </Select>
                </Field>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" size="sm" className="min-w-0" aria-expanded={showCreateGroup} aria-controls="create-table-group-form" onClick={() => setShowCreateGroup(current => !current)}>
                  <Plus className="h-4 w-4" /> Nuevo grupo
                </Button>
                <Button
                  type="submit"
                  form="table-group-edit-form"
                  size="sm"
                  className="min-w-0"
                  disabled={!selectedGroup || !groupEditForm.name.trim() || updateSelectedGroup.isPending || deleteSelectedGroup.isPending}
                >
                  {updateSelectedGroup.isPending ? 'Guardando cambios...' : 'Guardar cambios del grupo'}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="min-w-0 ring-red-200 text-red-700 hover:bg-red-50"
                  disabled={!selectedGroup || deleteSelectedGroup.isPending || updateSelectedGroup.isPending}
                  onClick={() => deleteSelectedGroup.mutate()}
                  data-testid="table-group-delete-button"
                >
                  <Trash2 className="h-4 w-4" />
                  {deleteSelectedGroup.isPending ? 'Eliminando...' : 'Eliminar grupo'}
                </Button>
              </div>
            </div>
            <div hidden={!showCreateGroup}>
              <form
                id="create-table-group-form"
                className="min-w-0 space-y-3 rounded-xl border border-stone-200 bg-stone-50/50 p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  createGroup.mutate();
                }}
              >
                <h4 className="text-sm font-bold text-ink">Crear grupo</h4>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Nombre del grupo" required>
                    <Input
                      value={groupForm.name}
                      onChange={(event) => setGroupForm((current) => ({ ...current, name: event.target.value }))}
                      placeholder="Salón, Exterior, Auxiliar"
                    />
                  </Field>
                  <Field label="Área">
                    <Input
                      value={groupForm.area}
                      onChange={(event) => setGroupForm((current) => ({ ...current, area: event.target.value }))}
                      placeholder="Salón principal"
                    />
                  </Field>
                </div>
                <Field label="Descripción">
                  <Textarea
                    value={groupForm.description}
                    onChange={(event) => setGroupForm((current) => ({ ...current, description: event.target.value }))}
                    className="min-h-16 py-2"
                  />
                </Field>
                <div className="rounded-xl border border-stone-200 bg-white p-3" data-testid="new-group-participants">
                  <p className="text-sm font-semibold text-ink">Meseros participantes</p>
                  <div className="mt-2 grid gap-1 sm:grid-cols-2">
                      <label className="flex min-h-9 items-center gap-2 text-sm sm:col-span-2">
                        <input type="checkbox" checked={waiters.length > 0 && waiters.every((waiter) => newGroupWaiterIds.includes(waiter.id))}
                          onChange={(event) => setNewGroupWaiterIds(event.target.checked ? waiters.map((waiter) => waiter.id) : [])} />
                        Todos los meseros activos
                      </label>
                      {waiters.map((waiter) => <label key={waiter.id} className="flex min-h-9 items-center gap-2 text-sm">
                        <input type="checkbox" checked={newGroupWaiterIds.includes(waiter.id)}
                          onChange={(event) => setNewGroupWaiterIds((current) => event.target.checked ? [...new Set([...current, waiter.id])] : current.filter((id) => id !== waiter.id))} />
                        {waiter.fullName}
                      </label>)}
                    </div>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="secondary" size="sm" className="min-w-0" onClick={() => setShowCreateGroup(false)}>Cancelar</Button>
                    <Button type="submit" size="sm" className="min-w-0" disabled={!groupForm.name.trim() || createGroup.isPending}>
                      {createGroup.isPending ? 'Creando grupo...' : 'Crear grupo de mesas'}
                    </Button>
                  </div>
                </form>
              </div>
              <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
                {selectedGroup ? (
                  <form
                    id="table-group-edit-form"
                    className="min-w-0 space-y-3 rounded-xl border border-brand-200 bg-brand-50/20 p-3 sm:p-4"
                    data-testid="admin-edit-table-group"
                    onSubmit={(event) => {
                      event.preventDefault();
                      updateSelectedGroup.mutate();
                    }}
                  >
                    <div>
                      <h3 className="text-base font-semibold text-ink">Editar grupo seleccionado</h3>
                      <p className="mt-1 hidden text-sm leading-5 text-stone-600 sm:block">
                        Cambia nombre, mesas y responsable sin crear duplicados.
                      </p>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                    <Field label="Nombre del grupo" required>
                        <Input
                          value={groupEditForm.name}
                          onChange={(event) => setGroupEditForm((current) => ({ ...current, name: event.target.value }))}
                        />
                      </Field>
                    <Field label="Estado del grupo">
                      <Select
                        value={groupEditForm.isActive ? 'active' : 'inactive'}
                        onChange={(event) =>
                          setGroupEditForm((current) => ({ ...current, isActive: event.target.value === 'active' }))
                        }
                      >
                        <option value="active">Activo</option>
                        <option value="inactive">Inactivo</option>
                      </Select>
                    </Field>
                  </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Área">
                        <Input
                          value={groupEditForm.area}
                          onChange={(event) => setGroupEditForm((current) => ({ ...current, area: event.target.value }))}
                        />
                      </Field>
                      <Field label="Color">
                        <Input
                          value={groupEditForm.color}
                          onChange={(event) => setGroupEditForm((current) => ({ ...current, color: event.target.value }))}
                          placeholder="#F59E0B"
                        />
                      </Field>
                    </div>
                    <Field label="Descripción">
                      <Textarea
                        value={groupEditForm.description}
                        onChange={(event) => setGroupEditForm((current) => ({ ...current, description: event.target.value }))}
                        className="min-h-16 py-2"
                      />
                    </Field>
                    <div className="rounded-xl border border-stone-200 bg-white p-3" data-testid="edit-group-participants">
                      <p className="text-sm font-semibold text-ink">Meseros participantes del grupo</p>
                      <p className="text-xs text-stone-600">Cada participante puede atender mesas del grupo. Las comandas mantienen su mesero asignado.</p>
                      <div className="mt-2 grid gap-x-3 gap-y-0.5 sm:grid-cols-2">
                      <label className="flex min-h-9 items-center gap-2 text-sm sm:col-span-2">
                        <input type="checkbox" checked={waiters.length > 0 && waiters.every((waiter) => editGroupWaiterIds.includes(waiter.id))}
                          onChange={(event) => setEditGroupWaiterIds(event.target.checked ? waiters.map((waiter) => waiter.id) : [])} />
                        Todos los meseros activos
                      </label>
                      {waiters.map((waiter) => <label key={waiter.id} className="flex min-h-9 items-center gap-2 text-sm">
                        <input type="checkbox" checked={editGroupWaiterIds.includes(waiter.id)}
                          onChange={(event) => setEditGroupWaiterIds((current) => event.target.checked ? [...new Set([...current, waiter.id])] : current.filter((id) => id !== waiter.id))} />
                        {waiter.fullName}
                      </label>)}
                    </div>
                    <details className="mt-2 border-t border-stone-100 pt-2">
                      <summary className="cursor-pointer text-xs font-semibold text-stone-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Agregar mesero participante al grupo</summary>
                      <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                        <Field label="Asignar mesero">
                          <Select
                            className="h-10"
                            value={groupForm.waiterId}
                            onChange={(event) => setGroupForm((current) => ({ ...current, waiterId: event.target.value }))}
                          >
                            <option value="">Selecciona responsable</option>
                            {waiters.map((waiter) => (
                              <option key={waiter.id} value={waiter.id}>
                                {waiter.fullName}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="min-w-0 self-end"
                          disabled={!selectedGroup?.isActive || !groupForm.waiterId || assignWaiterToGroup.isPending}
                          onClick={() => assignWaiterToGroup.mutate()}
                        >
                          {assignWaiterToGroup.isPending ? 'Asignando...' : 'Asignar mesero'}
                        </Button>
                      </div>
                    </details>
                  </div>

                  <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-ink">Mesas del grupo</p>
                      <Badge tone="neutral">{groupEditTableIds.length} seleccionadas</Badge>
                    </div>
                    <p className="mt-2 text-xs text-stone-600">Una mesa puede pertenecer a varios grupos. Los cambios solo afectan al grupo seleccionado.</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button type="button" variant="secondary" size="sm" onClick={() => setGroupEditTableIds((current) => [...new Set([...current, ...activeTables.map((table) => table.id)])])}>Seleccionar todas</Button>
                      <Button type="button" variant="secondary" size="sm" onClick={() => setGroupEditTableIds([])}>Limpiar selección</Button>
                    </div>
                    <div data-testid="group-table-options" className="mt-2 grid max-h-[28rem] gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                      {orderedTables.filter((table) => activeTables.some((entry) => entry.id === table.id) || groupEditTableIds.includes(table.id) || selectedGroup.tables.some((entry) => entry.id === table.id)).map((table) => {
                        const checked = groupEditTableIds.includes(table.id);
                        const directAssignment = activeDirectAssignmentsByTableId.get(table.id);
                        return (
                          <label
                            key={table.id}
                            className="flex min-w-0 items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-sm has-[:checked]:border-brand-300 has-[:checked]:bg-brand-50/40"
                          >
                            <input
                              type="checkbox"
                              className="h-4 w-4 shrink-0 rounded border-stone-300 text-brand-600"
                              aria-label={table.label}
                              disabled={!checked && (!table.isActive || table.status === 'OUT_OF_SERVICE')}
                              checked={checked}
                              onChange={(event) =>
                                setGroupEditTableIds((current) =>
                                  event.target.checked
                                    ? [...new Set([...current, table.id])]
                                    : current.filter((tableId) => tableId !== table.id),
                                )
                              }
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block break-words font-semibold text-ink">{table.label}</span>
                              <span className="block break-words text-[11px] leading-4 text-stone-500">
                                {table.area ?? 'Sin área'}
                                {(tableGroups.data ?? []).filter((group) => group.id !== selectedGroup.id && group.tables.some((entry) => entry.id === table.id)).map((group) => ` · ${group.name}`).join('')}
                                {directAssignment ? ` · Asignación directa: ${directAssignment.waiter.fullName}` : ''}
                              </span>
                            </span>
                            {directAssignment ? <Badge tone="info" className="max-w-[40%] whitespace-normal text-center">Prioridad directa</Badge> : null}
                          </label>
                        );
                      })}
                    </div>
                  </div>


                </form>
              ) : null}

              {activeTables.length > 0 ? (
                <div className="min-w-0 space-y-3 rounded-xl border border-stone-200 p-3 sm:p-4" data-testid="admin-direct-table-assignment">
                  <div>
                    <h3 className="text-base font-semibold text-ink">Asignación directa</h3>
                    <p className="mt-1 hidden text-sm leading-5 text-stone-600 sm:block">
                      Excepción global por mesa. Tiene prioridad sobre todos sus grupos; selecciona Usar grupos para retirarla.
                    </p>
                  </div>
                  <Input aria-label="Buscar mesa para asignación directa" placeholder="Buscar mesa…" value={directSearch} onChange={(event) => setDirectSearch(event.target.value)} />
                  <div className="divide-y divide-stone-100 sm:max-h-[42rem] sm:overflow-y-auto sm:pr-1">
                    {activeTables.filter((table) => matchesTableFilters(table, directSearch, 'ALL')).map((table) => {
                      const directAssignment = activeDirectAssignmentsByTableId.get(table.id);
                      return (
                        <div key={table.id} className="grid min-w-0 items-center gap-1.5 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-ink">{table.label}</p>
                              <p className="mt-0.5 break-words text-[11px] leading-4 text-stone-500">
                                {directAssignment ? `Directa: ${directAssignment.waiter.fullName}` : ((tableGroups.data ?? []).filter((group) => group.isActive && group.tables.some((entry) => entry.id === table.id)).map((group) => group.name).join(', ') || 'Sin grupo asignado')}
                              </p>
                            </div>
                            {directAssignment ? <Badge tone="info">Directa</Badge> : <Badge tone="neutral">Grupo</Badge>}
                          </div>
                          <Select
                            className="min-w-0 px-3 pr-8 sm:h-10"
                            disabled={assignTableDirectly.isPending}
                            aria-label={`Asignar mesero a ${table.label}`}
                            value={directAssignment?.waiterId ?? ''}
                            onChange={(event) => {
                              assignTableDirectly.mutate({ tableId: table.id, waiterId: event.target.value });
                            }}
                          >
                            <option value="">Usar grupos</option>
                            {waiters.map((waiter) => (
                              <option key={waiter.id} value={waiter.id}>
                                {waiter.fullName}
                              </option>
                            ))}
                          </Select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}

function getOrderTypeLabel(type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'COUNTER') {
  switch (type) {
    case 'DINE_IN':
      return 'MESA';
    case 'DELIVERY':
      return 'DOMICILIO';
    case 'TAKEAWAY':
      return 'LLEVAR';
    case 'COUNTER':
    default:
      return 'MOSTRADOR';
  }
}

function getOrderTypeVisual(type: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'COUNTER') {
  switch (type) {
    case 'DINE_IN':
      return 'inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-sky-700';
    case 'DELIVERY':
      return 'inline-flex items-center rounded-full border border-violet-200 bg-violet-50 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-violet-700';
    case 'TAKEAWAY':
      return 'inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-emerald-700';
    case 'COUNTER':
    default:
      return 'inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-amber-800';
  }
}

function getTableVisual(status: TableStatus, isActive: boolean) {
  if (!isActive || status === 'OUT_OF_SERVICE') {
    return { tone: 'danger' as const, label: 'Fuera de servicio', dot: 'bg-red-500' };
  }

  if (status === 'FREE') {
    return { tone: 'success' as const, label: 'Libre', dot: 'bg-emerald-500' };
  }

  if (status === 'PAYMENT_PENDING') {
    return { tone: 'info' as const, label: 'Pago pendiente', dot: 'bg-sky-500' };
  }

  if (status === 'RESERVED') {
    return { tone: 'default' as const, label: 'Reservada', dot: 'bg-amber-500' };
  }

  return { tone: 'default' as const, label: 'Ocupada', dot: 'bg-brand-500' };
}

function translateOrderStatus(status: string) {
  const labels: Record<string, string> = {
    OPEN: 'Abierta',
    IN_PREPARATION: 'En preparación',
    SERVED: 'Servida',
    PAYMENT_PENDING: 'Pendiente de cobro',
    PAID: 'Pagada',
    CANCELLED: 'Cancelada',
  };

  return labels[status] ?? status;
}

function compareTablesForMap(left: DiningTable, right: DiningTable) {
  const leftNumber = extractTrailingNumber(left.label);
  const rightNumber = extractTrailingNumber(right.label);

  if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) {
    return leftNumber - rightNumber;
  }

  if (leftNumber !== null && rightNumber === null) {
    return -1;
  }

  if (leftNumber === null && rightNumber !== null) {
    return 1;
  }

  return left.label.localeCompare(right.label, 'es', { numeric: true, sensitivity: 'base' });
}

function extractTrailingNumber(label: string) {
  const match = label.match(/(\d+)(?!.*\d)/);
  return match ? Number(match[1]) : null;
}
