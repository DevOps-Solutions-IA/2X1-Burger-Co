'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Clock3, DatabaseBackup, MapPin, MessageCircle, Printer, Settings2, Store, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SectionTitle } from '@/components/ui/section-title';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api';
import { openThermalPrinterTestPdf } from '@/lib/sale-receipt-preview';

type SettingRecord = {
  key: string;
  category: string | null;
  description: string | null;
  value: Record<string, unknown>;
};

type SettingsForm = {
  businessName: string;
  nit: string;
  email: string;
  logoUrl: string;
  phone: string;
  address: string;
  currency: string;
  receiptFooter: string;
  allowOpenSaleWithoutSession: boolean;
  timezone: string;
  printSignature: boolean;
  thermalEnabled: boolean;
  thermalPaperWidthMm: 58 | 80;
  thermalPrinterName: string;
  closingSummaryEnabled: boolean;
  closingSummaryGroupLabel: string;
  closingSummaryGroupInviteCode: string;
  closingSummaryGroupJid: string;
};

type ThermalPrinterSettings = {
  enabled: boolean;
  paperWidthMm: 58 | 80;
  mode: 'browser';
  printerName?: string;
  status: 'DRIVER_NOT_VERIFIED';
};

type DeliveryOriginConfiguration = {
  origin: {
    latitude: number | null;
    longitude: number | null;
    label: string;
    address: string | null;
    configured: boolean;
    source: 'settings' | 'environment' | 'missing' | 'invalid' | 'unavailable';
  };
  providers: {
    enabled: boolean;
    geocoding: string | null;
    routing: string | null;
    weather: string | null;
  };
  quoteReadiness: string;
};

type DeliveryOriginForm = {
  latitude: string;
  longitude: string;
  label: string;
  address: string;
};

type OperationsStatus = {
  backup: {
    cronExpression: string;
    nextRunAt: string | null;
    latest: {
      fileName: string;
      absolutePath: string;
      sizeBytes: number;
      createdAt: string;
    } | null;
  };
  catalogSyncEvents: Array<{
    id: string;
    action: string;
    createdAt: string;
    entityId: string | null;
    actor: string;
    source: string | null;
    reason: string | null;
  }>;
};

const initialForm: SettingsForm = {
  businessName: '2x1 Burger Co',
  nit: '',
  email: '',
  logoUrl: '',
  phone: '',
  address: '',
  currency: 'COP',
  receiptFooter: '',
  allowOpenSaleWithoutSession: false,
  timezone: 'America/Bogota',
  printSignature: true,
  thermalEnabled: true,
  thermalPaperWidthMm: 80,
  thermalPrinterName: '',
  closingSummaryEnabled: false,
  closingSummaryGroupLabel: '',
  closingSummaryGroupInviteCode: '',
  closingSummaryGroupJid: '',
};

const VERIFIED_ORIGIN_SUGGESTION: DeliveryOriginForm = {
  latitude: '3.2546323',
  longitude: '-76.5565635',
  label: '2X1 Burger Co',
  address: 'Cra 22 # 8A SUR - 04 Local 3',
};

export default function SettingsPage() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<SettingsForm>(initialForm);
  const [deliveryOriginForm, setDeliveryOriginForm] = useState<DeliveryOriginForm>({
    latitude: '', longitude: '', label: '2X1 Burger Co', address: '',
  });
  const [testingPrinter, setTestingPrinter] = useState(false);
  const printerTestInFlight = useRef(false);

  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<SettingRecord[]>('/settings'),
  });
  const thermalPrinter = useQuery({
    queryKey: ['settings-thermal-printer'],
    queryFn: () => apiFetch<ThermalPrinterSettings>('/settings/thermal-printer'),
  });
  const operationsStatus = useQuery({
    queryKey: ['settings-operations-status'],
    queryFn: () => apiFetch<OperationsStatus>('/settings/operations-status'),
  });
  const deliveryOriginConfiguration = useQuery({
    queryKey: ['settings-delivery-origin'],
    queryFn: () => apiFetch<DeliveryOriginConfiguration>('/settings/delivery-origin'),
  });

  useEffect(() => {
    if (!settings.data || !thermalPrinter.data) {
      return;
    }

    const profile = settings.data.find((item) => item.key === 'business.profile')?.value ?? {};
    const posDefaults = settings.data.find((item) => item.key === 'pos.defaults')?.value ?? {};
    const reports = settings.data.find((item) => item.key === 'reports.daily-close')?.value ?? {};
    const whatsapp = settings.data.find((item) => item.key === 'whatsapp.closing-summary')?.value ?? {};

    setForm({
      businessName: String(profile.name ?? initialForm.businessName),
      nit: String(profile.nit ?? profile.taxId ?? ''),
      email: String(profile.email ?? ''),
      logoUrl: String(profile.logoUrl ?? ''),
      phone: String(profile.phone ?? ''),
      address: String(profile.address ?? ''),
      currency: String(profile.currency ?? 'COP'),
      receiptFooter: String(posDefaults.receiptFooter ?? ''),
      allowOpenSaleWithoutSession: Boolean(posDefaults.allowOpenSaleWithoutSession ?? false),
      timezone: String(reports.timezone ?? 'America/Bogota'),
      printSignature: Boolean(reports.printSignature ?? true),
      thermalEnabled: thermalPrinter.data.enabled ?? true,
      thermalPaperWidthMm: thermalPrinter.data.paperWidthMm === 58 ? 58 : 80,
      thermalPrinterName: String(thermalPrinter.data.printerName ?? ''),
      closingSummaryEnabled: Boolean(whatsapp.enabled ?? false),
      closingSummaryGroupLabel: String(whatsapp.groupLabel ?? ''),
      closingSummaryGroupInviteCode: String(whatsapp.groupInviteCode ?? ''),
      closingSummaryGroupJid: String(whatsapp.groupJid ?? ''),
    });
  }, [settings.data, thermalPrinter.data]);

  useEffect(() => {
    const configuration = deliveryOriginConfiguration.data;
    if (!configuration) return;
    const { origin } = configuration;
    if (origin.source === 'missing' || origin.source === 'invalid') {
      setDeliveryOriginForm(VERIFIED_ORIGIN_SUGGESTION);
      return;
    }
    setDeliveryOriginForm({
      latitude: origin.latitude === null ? '' : String(origin.latitude),
      longitude: origin.longitude === null ? '' : String(origin.longitude),
      label: origin.label || '2X1 Burger Co',
      address: origin.address ?? '',
    });
  }, [deliveryOriginConfiguration.data]);

  const settingsError = settings.isError || thermalPrinter.isError;
  const settingsReady = Boolean(settings.data && thermalPrinter.data) && !settingsError;
  const thermalDirty =
    form.thermalEnabled !== (thermalPrinter.data?.enabled ?? true) ||
    form.thermalPaperWidthMm !== (thermalPrinter.data?.paperWidthMm === 58 ? 58 : 80) ||
    form.thermalPrinterName !== String(thermalPrinter.data?.printerName ?? '');

  const saveSettings = useMutation({
    mutationFn: () => {
      if (!settingsReady) {
        throw new Error('Espera a que se cargue la configuración antes de guardar.');
      }
      return apiFetch('/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          items: [
            {
              key: 'business.profile',
              category: 'business',
              description: 'Perfil básico del negocio',
              value: {
                ...(settings.data?.find((item) => item.key === 'business.profile')?.value ?? {}),
                name: form.businessName,
                nit: form.nit,
                email: form.email,
                logoUrl: form.logoUrl,
                phone: form.phone,
                address: form.address,
                currency: form.currency,
              },
            },
            {
              key: 'pos.defaults',
              category: 'pos',
              description: 'Comportamiento por defecto del punto de venta',
              value: {
                receiptFooter: form.receiptFooter,
                allowOpenSaleWithoutSession: form.allowOpenSaleWithoutSession,
              },
            },
            {
              key: 'reports.daily-close',
              category: 'reports',
              description: 'Configuración visual del cierre diario',
              value: {
                printSignature: form.printSignature,
                timezone: form.timezone,
              },
            },
            {
              key: 'printing.thermal',
              category: 'printing',
              description: 'Configuración de impresión térmica',
              value: {
                enabled: form.thermalEnabled,
                paperWidthMm: form.thermalPaperWidthMm,
                mode: 'browser',
                printerName: form.thermalPrinterName,
              },
            },
          ],
        }),
      });
    },
    onSuccess: async () => {
      toast.success('Configuración actualizada');
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      await queryClient.invalidateQueries({ queryKey: ['settings-thermal-printer'] });
      await queryClient.invalidateQueries({ queryKey: ['thermal-printer'] });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'No fue posible actualizar la configuración'),
  });

  const saveDeliveryOrigin = useMutation({
    mutationFn: () => {
      const configuration = deliveryOriginConfiguration.data;
      if (!configuration || deliveryOriginConfiguration.isError || configuration.origin.source === 'unavailable') {
        throw new Error('No se pudo verificar la configuración actual. Reintenta antes de guardar.');
      }
      const latitudeText = deliveryOriginForm.latitude.trim();
      const longitudeText = deliveryOriginForm.longitude.trim();
      const latitude = Number(latitudeText);
      const longitude = Number(longitudeText);
      if (!latitudeText || !longitudeText || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
          latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        throw new Error('Ingresa un par completo de coordenadas dentro de los rangos permitidos.');
      }
      const label = deliveryOriginForm.label.trim();
      const address = deliveryOriginForm.address.trim();
      if (!label || label.length > 120 || address.length > 300) {
        throw new Error('Revisa el nombre y la dirección del punto de salida.');
      }
      return apiFetch('/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          items: [{
            key: 'delivery.origin',
            category: 'delivery',
            description: 'Ubicación base para consultas de domicilio',
            value: { latitude, longitude, label, address },
          }],
        }),
      });
    },
    onSuccess: async () => {
      toast.success('Ubicación base guardada');
      await queryClient.invalidateQueries({ queryKey: ['settings-delivery-origin'] });
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'No fue posible guardar la ubicación base'),
  });

  const deliveryOriginCanSave = Boolean(deliveryOriginConfiguration.data) &&
    !deliveryOriginConfiguration.isError &&
    deliveryOriginConfiguration.data?.origin.source !== 'unavailable' &&
    !saveDeliveryOrigin.isPending;
  const originConfiguration = deliveryOriginConfiguration.data;
  const originStatusText = deliveryOriginConfiguration.isError
    ? 'No se pudo consultar la ubicación'
    : originConfiguration?.origin.source === 'settings'
      ? originConfiguration.origin.configured ? 'Guardada en Configuración' : 'Sin coordenadas guardadas'
      : originConfiguration?.origin.source === 'environment'
        ? 'Tomada del entorno; puedes guardarla aquí'
        : originConfiguration?.origin.source === 'invalid'
          ? 'Configuración anterior inválida; revisa el par sugerido'
          : originConfiguration?.origin.source === 'unavailable'
            ? 'Base de datos de configuración no disponible'
            : originConfiguration?.origin.source === 'missing'
              ? 'Pin confirmado; ubicación aún no está guardada'
              : 'Consultando ubicación base';
  const quoteReadinessText = originConfiguration?.quoteReadiness === 'EXTERNAL_PROVIDERS_DISABLED'
    ? 'Proveedores externos desactivados'
    : originConfiguration?.quoteReadiness === 'ORIGIN_COORDINATES_MISSING'
      ? 'Falta guardar el punto de salida'
      : originConfiguration?.quoteReadiness === 'ORIGIN_CONFIGURATION_UNAVAILABLE'
        ? 'No se pudo verificar el punto de salida'
        : originConfiguration?.quoteReadiness === 'ROUTING_PROVIDER_UNAVAILABLE'
          ? 'Proveedor de rutas no configurado'
          : originConfiguration?.quoteReadiness === 'READY_FOR_DESTINATION'
            ? 'Origen y proveedor de rutas disponibles; cada destino se valida al cotizar'
            : 'Estado de cotización no disponible';
  const providerStatusText = !originConfiguration
    ? deliveryOriginConfiguration.isError ? 'No se pudo consultar el estado' : 'Consultando proveedores'
    : originConfiguration.providers.enabled ? 'Proveedores externos habilitados' : 'Proveedores externos desactivados';

  const testThermalPrinter = async () => {
    if (!settingsReady || saveSettings.isPending || thermalDirty || !form.thermalEnabled || printerTestInFlight.current) return;
    printerTestInFlight.current = true;
    setTestingPrinter(true);
    try {
      // Keep the helper in the click stack so it can open the PDF popup synchronously.
      await openThermalPrinterTestPdf();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No fue posible abrir el PDF de prueba.');
    } finally {
      printerTestInFlight.current = false;
      setTestingPrinter(false);
    }
  };

  const settingCards = useMemo(
    () => [
      { icon: Store, label: 'Negocio', value: form.businessName || 'Sin nombre' },
      { icon: Wallet, label: 'Moneda', value: form.currency || 'COP' },
      { icon: Printer, label: 'Firma impresa', value: form.printSignature ? 'Habilitada' : 'Oculta' },
    ],
    [form.businessName, form.currency, form.printSignature],
  );

  const operationsCards = useMemo(
    () => [
      {
        icon: DatabaseBackup,
        label: 'Último backup',
        value: operationsStatus.data?.backup.latest
          ? new Date(operationsStatus.data.backup.latest.createdAt).toLocaleString('es-CO')
          : 'Sin backup detectado',
      },
      {
        icon: Clock3,
        label: 'Próximo backup',
        value: operationsStatus.data?.backup.nextRunAt
          ? new Date(operationsStatus.data.backup.nextRunAt).toLocaleString('es-CO')
          : operationsStatus.data?.backup.cronExpression ?? 'No configurado',
      },
      {
        icon: Settings2,
        label: 'Catálogo auditado',
        value: `${operationsStatus.data?.catalogSyncEvents.length ?? 0} eventos recientes`,
      },
      {
        icon: MessageCircle,
        label: 'WhatsApp cierre',
        value: form.closingSummaryEnabled
          ? form.closingSummaryGroupLabel || (form.closingSummaryGroupJid ? 'Grupo enlazado' : 'Grupo pendiente')
          : 'Desactivado',
      },
    ],
    [operationsStatus.data, form.closingSummaryEnabled, form.closingSummaryGroupJid, form.closingSummaryGroupLabel],
  );

  return (
    <div className="space-y-6 p-6 lg:p-8">
      <SectionTitle
        eyebrow="Administracion"
        title="Configuracion"
        description="Perfil comercial, reglas operativas y cierre diario."
      />

      <div className="grid gap-3 md:grid-cols-3">
        {settingCards.map((item) => {
          const Icon = item.icon;
          return (
            <Card key={item.label} className="bg-white/95">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold text-stone-400">{item.label}</p>
                  <p className="mt-1 text-[18px] font-extrabold text-ink">{item.value}</p>
                </div>
                <div className="rounded-xl bg-stone-100 p-2.5 text-stone-500">
                  <Icon className="h-5 w-5" />
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      <Card className="space-y-3">
        {settingsError ? (
          <div role="alert" className="space-y-3">
            <Badge tone="danger">No se pudo cargar la configuración</Badge>
            <p className="text-[11px] text-stone-500">Reintenta antes de guardar o probar la impresión.</p>
            <Button type="button" variant="secondary" onClick={() => {
              void settings.refetch();
              void thermalPrinter.refetch();
            }}>Reintentar</Button>
          </div>
        ) : (
          <Badge tone={settingsReady ? 'info' : 'neutral'} role="status">
            {settingsReady ? 'Configuración cargada' : 'Cargando configuración...'}
          </Badge>
        )}
      </Card>

      <form
        className="grid gap-5 xl:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!settingsReady || saveSettings.isPending) return;
          saveSettings.mutate();
        }}
      >
        <Card className="h-full space-y-4">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-stone-100 p-2.5 text-stone-600">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-extrabold text-ink">Perfil del negocio</h2>
              <p className="text-[11px] text-stone-500">Datos visibles en reportes.</p>
            </div>
          </div>
          <Field label="Nombre del negocio">
            <Input value={form.businessName} onChange={(event) => setForm((current) => ({ ...current, businessName: event.target.value }))} />
          </Field>
          <Field label="NIT">
            <Input value={form.nit} onChange={(event) => setForm((current) => ({ ...current, nit: event.target.value }))} />
          </Field>
          <Field label="Correo del negocio">
            <Input type="email" value={form.email} onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))} />
          </Field>
          <Field label="Teléfono">
            <Input value={form.phone} onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))} />
          </Field>
          <Field label="Logo URL">
            <Input value={form.logoUrl} onChange={(event) => setForm((current) => ({ ...current, logoUrl: event.target.value }))} placeholder="https://..." />
          </Field>
          <Field label="Dirección">
            <Textarea value={form.address} onChange={(event) => setForm((current) => ({ ...current, address: event.target.value }))} className="min-h-24" />
          </Field>
          <Field label="Moneda">
            <Input value={form.currency} onChange={(event) => setForm((current) => ({ ...current, currency: event.target.value }))} />
          </Field>
        </Card>

        <Card className="h-full space-y-4">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-stone-100 p-2.5 text-stone-600">
              <Settings2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-extrabold text-ink">Punto de venta y operación</h2>
              <p className="text-[11px] text-stone-500">Comportamiento del flujo de caja y venta.</p>
            </div>
          </div>
          <Field label="Mensaje pie de recibo">
            <Textarea value={form.receiptFooter} onChange={(event) => setForm((current) => ({ ...current, receiptFooter: event.target.value }))} className="min-h-24" />
          </Field>
          <label className="flex items-center justify-between rounded-[1.5rem] border border-stone-200 bg-stone-50 px-3.5 py-3.5">
            <div>
              <p className="text-[14px] font-bold text-ink">Permitir venta sin caja</p>
              <p className="text-[11px] text-stone-500">Mantener apagado en operacion.</p>
            </div>
            <input
              type="checkbox"
              checked={form.allowOpenSaleWithoutSession}
              onChange={(event) =>
                setForm((current) => ({ ...current, allowOpenSaleWithoutSession: event.target.checked }))
              }
              className="h-5 w-5 rounded border-stone-300 text-brand-600 focus:ring-brand-500"
            />
          </label>

          <div className="space-y-4 border-t border-stone-200 pt-4">
            <div>
              <h3 className="text-[15px] font-extrabold text-ink">Impresora térmica</h3>
              <p className="text-[11px] text-stone-500">Guardar la configuración no confirma una conexión física. La impresora se elige en el diálogo del equipo.</p>
            </div>
            <Badge tone="warning">Controlador no verificado</Badge>
            <label className="flex items-center justify-between rounded-[1.5rem] border border-stone-200 bg-stone-50 px-3.5 py-3.5">
              <div>
                <p className="text-[14px] font-bold text-ink">Habilitar impresión térmica</p>
                <p className="text-[11px] text-stone-500">Habilita los recibos PDF; no conecta dispositivos.</p>
              </div>
              <input
                type="checkbox"
                aria-label="Habilitar impresión térmica"
                checked={form.thermalEnabled}
                disabled={!settingsReady || saveSettings.isPending}
                onChange={(event) => setForm((current) => ({ ...current, thermalEnabled: event.target.checked }))}
                className="h-5 w-5 rounded border-stone-300 text-brand-600 focus:ring-brand-500"
              />
            </label>
            <Field label="Ancho del papel">
              <Select
                value={form.thermalPaperWidthMm}
                disabled={!settingsReady || saveSettings.isPending}
                onChange={(event) => setForm((current) => ({ ...current, thermalPaperWidthMm: event.target.value === '58' ? 58 : 80 }))}
              >
                <option value={80}>80 mm</option>
                <option value={58}>58 mm</option>
              </Select>
            </Field>
            <Field label="Modo de impresión">
              <Input value="Controlador del equipo / navegador" readOnly disabled />
            </Field>
            <Field label="Nombre de referencia" hint="Opcional. Solo identifica el equipo; no selecciona ni conecta una impresora.">
              <Input
                value={form.thermalPrinterName}
                disabled={!settingsReady || saveSettings.isPending}
                onChange={(event) => setForm((current) => ({ ...current, thermalPrinterName: event.target.value }))}
              />
            </Field>
            <p className="text-[11px] text-stone-500">La prueba usa la configuración guardada. Guarda los cambios antes de probar y verifica el controlador imprimiendo el PDF desde el navegador.</p>
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              disabled={!settingsReady || saveSettings.isPending || testingPrinter || thermalDirty || !form.thermalEnabled}
              onClick={testThermalPrinter}
            >Probar impresión</Button>
          </div>
        </Card>

        <Card className="h-full space-y-4">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-stone-100 p-2.5 text-stone-600">
              <Printer className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-extrabold text-ink">Cierre y reporte</h2>
              <p className="text-[11px] text-stone-500">Parámetros de cierre diario e impresión.</p>
            </div>
          </div>
          <Field label="Zona horaria" hint="Fijada en Bogota, Colombia.">
            <Input value={form.timezone} readOnly disabled />
          </Field>
          <label className="flex items-center justify-between rounded-[1.5rem] border border-stone-200 bg-stone-50 px-3.5 py-3.5">
            <div>
              <p className="text-[14px] font-bold text-ink">Mostrar firma en PDF</p>
              <p className="text-[11px] text-stone-500">Validacion manual en PDF.</p>
            </div>
            <input
              type="checkbox"
              checked={form.printSignature}
              onChange={(event) => setForm((current) => ({ ...current, printSignature: event.target.checked }))}
              className="h-5 w-5 rounded border-stone-300 text-brand-600 focus:ring-brand-500"
            />
          </label>
          <label className="flex items-center justify-between rounded-[1.5rem] border border-stone-200 bg-stone-50 px-3.5 py-3.5">
            <div>
              <p className="text-[14px] font-bold text-ink">Cierre a WhatsApp legado</p>
              <p className="text-[11px] text-stone-500">Configuración histórica, sin envío productivo.</p>
            </div>
            <input
              type="checkbox"
              checked={form.closingSummaryEnabled}
              disabled
              readOnly
              className="h-5 w-5 rounded border-stone-300 text-brand-600 focus:ring-brand-500"
            />
          </label>
          <Field label="Nombre del grupo de cierre">
            <Input
              value={form.closingSummaryGroupLabel}
              disabled
              readOnly
              placeholder="Ej. Equipo cierre nocturno"
            />
          </Field>
          <Field
            label="Código o enlace del grupo"
            hint="Dato histórico. El transporte legado ya no acepta enlaces."
          >
            <Input
              value={form.closingSummaryGroupInviteCode}
              disabled
              readOnly
              placeholder="https://chat.whatsapp.com/..."
            />
          </Field>
          <Field label="Grupo enlazado">
            <Input value={form.closingSummaryGroupJid} readOnly disabled placeholder="Sin grupo histórico" />
          </Field>

          <Button
            type="button"
            variant="secondary"
            className="w-full"
            disabled
            data-testid="settings-whatsapp-group-retired"
          >
            Integración de grupo retirada
          </Button>

          <Button type="submit" className="w-full" disabled={!settingsReady || saveSettings.isPending}>
            {saveSettings.isPending ? 'Guardando configuración...' : 'Guardar configuración'}
          </Button>
        </Card>
      </form>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(18rem,0.85fr)]">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (deliveryOriginCanSave) saveDeliveryOrigin.mutate();
          }}
        >
          <Card className="h-full space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="rounded-xl bg-stone-100 p-2.5 text-stone-600"><MapPin className="h-5 w-5" /></div>
                <div>
                  <h2 className="text-[15px] font-extrabold text-ink">Ubicación base de domicilios</h2>
                  <p className="text-[11px] text-stone-500">Punto de salida para búsqueda geográfica y consulta de rutas.</p>
                </div>
              </div>
              <Badge tone={originConfiguration?.origin.configured ? 'success' : deliveryOriginConfiguration.isError ? 'danger' : 'warning'} role="status">
                {originStatusText}
              </Badge>
            </div>

            <Field label="Nombre del punto de salida">
              <Input
                value={deliveryOriginForm.label}
                maxLength={120}
                required
                disabled={!deliveryOriginCanSave}
                onChange={(event) => setDeliveryOriginForm((current) => ({ ...current, label: event.target.value }))}
              />
            </Field>
            <Field label="Dirección de origen" hint="Referencia legible; las coordenadas son la ubicación utilizada por los proveedores.">
              <Input
                value={deliveryOriginForm.address}
                maxLength={300}
                required
                disabled={!deliveryOriginCanSave}
                onChange={(event) => setDeliveryOriginForm((current) => ({ ...current, address: event.target.value }))}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Latitud" hint="Entre -90 y 90">
                <Input
                  type="number"
                  inputMode="decimal"
                  min={-90}
                  max={90}
                  step="any"
                  required
                  value={deliveryOriginForm.latitude}
                  disabled={!deliveryOriginCanSave}
                  onChange={(event) => setDeliveryOriginForm((current) => ({ ...current, latitude: event.target.value }))}
                />
              </Field>
              <Field label="Longitud" hint="Entre -180 y 180">
                <Input
                  type="number"
                  inputMode="decimal"
                  min={-180}
                  max={180}
                  step="any"
                  required
                  value={deliveryOriginForm.longitude}
                  disabled={!deliveryOriginCanSave}
                  onChange={(event) => setDeliveryOriginForm((current) => ({ ...current, longitude: event.target.value }))}
                />
              </Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-200 pt-4">
              <a
                href="https://maps.app.goo.gl/TCkt12BCLGNXtwVr6"
                target="_blank"
                rel="noreferrer"
                className="text-[12px] font-bold text-brand-700 underline decoration-brand-300 underline-offset-4 hover:text-brand-900"
              >Ver pin confirmado en Google Maps</a>
              <Button type="submit" disabled={!deliveryOriginCanSave}>
                {saveDeliveryOrigin.isPending ? 'Guardando ubicación...' : 'Guardar ubicación base'}
              </Button>
            </div>
            {deliveryOriginConfiguration.isError ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-[12px] text-rose-900">
                <span>No se pudo leer la ubicación guardada. No se habilitó el guardado.</span>
                <Button type="button" variant="secondary" onClick={() => void deliveryOriginConfiguration.refetch()}>Reintentar</Button>
              </div>
            ) : null}
          </Card>
        </form>

        <Card className="h-full space-y-4">
          <div>
            <h2 className="text-[15px] font-extrabold text-ink">Estado del cálculo de rutas</h2>
            <p className="mt-0.5 text-[12px] text-stone-500">Estado técnico real; guardar el punto no activa proveedores.</p>
          </div>
          <Badge tone={!originConfiguration ? deliveryOriginConfiguration.isError ? 'danger' : 'neutral' : originConfiguration.providers.enabled ? 'success' : 'warning'} role="status">
            {providerStatusText}
          </Badge>
          <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50 p-3 text-[12px]">
            <div className="flex justify-between gap-3"><span className="text-stone-500">Geocodificación</span><strong className="text-ink">{originConfiguration ? originConfiguration.providers.geocoding ?? 'No configurada' : 'Consultando...'}</strong></div>
            <div className="flex justify-between gap-3"><span className="text-stone-500">Rutas</span><strong className="text-ink">{originConfiguration ? originConfiguration.providers.routing ?? 'No configuradas' : 'Consultando...'}</strong></div>
          </div>
          <p className="rounded-xl border border-stone-200 bg-white px-3 py-3 text-[12px] leading-5 text-stone-700" role="status">
            {quoteReadinessText}
          </p>
          <p className="text-[11px] leading-5 text-stone-500">
            El origen actualizado se usa en nuevas consultas. Las tarifas ya guardadas en comandas y ventas no se recalculan ni se modifican.
          </p>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card className="space-y-3">
          <div>
            <h2 className="text-[15px] font-extrabold text-ink">Respaldo y proteccion</h2>
            <p className="mt-0.5 text-[12px] text-stone-500">Backup automatico y referencias operativas.</p>
          </div>
          <div className="grid gap-2 grid-cols-2 sm:grid-cols-4">
            {operationsCards.map((item) => (

                <div key={item.label} className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5">
                  <p className="text-[9px] font-bold uppercase tracking-[0.1em] text-stone-400">{item.label}</p>
                  <p className="mt-0.5 text-[11px] font-bold text-ink truncate">{item.value}</p>
                </div>
              ))}
          </div>
          <div className="rounded-xl border border-stone-200 bg-stone-50/60 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">Detalle tecnico</p>
              <span className="rounded-full border border-stone-200 bg-white px-2 py-0.5 text-[10px] font-bold text-stone-500">Automatico</span>
            </div>
            <div className="grid gap-1 text-[11px]">
              <div className="flex justify-between gap-2"><span className="text-stone-500">Cron</span><span className="font-bold text-ink">{operationsStatus.data?.backup.cronExpression ?? '—'}</span></div>
              <div className="flex justify-between gap-2"><span className="text-stone-500">Archivo</span><span className="font-bold text-ink truncate">{operationsStatus.data?.backup.latest?.fileName ?? '—'}</span></div>
              <div className="flex justify-between gap-2"><span className="text-stone-500">Tamano</span><span className="font-bold text-ink">{operationsStatus.data?.backup.latest ? `${(operationsStatus.data.backup.latest.sizeBytes / 1024 / 1024).toFixed(2)} MB` : '—'}</span></div>
            </div>
          </div>
        </Card>

        <Card className="space-y-3">
          <div>
            <h2 className="text-[15px] font-extrabold text-ink">Trazabilidad de catalogo</h2>
            <p className="mt-0.5 text-[12px] text-stone-500">Cambios recientes de sincronizacion.</p>
          </div>
          <div className="max-h-[16rem] space-y-1.5 overflow-y-auto">
            {operationsStatus.data?.catalogSyncEvents.length ? (
              operationsStatus.data.catalogSyncEvents.map((event) => (
                <div key={event.id} className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-bold text-ink">{event.action} &middot; {event.actor}</p>
                    <p className="text-[10px] text-stone-400">{new Date(event.createdAt).toLocaleString('es-CO')}</p>
                  </div>
                </div>
              ))
            ) : (
              <div className="rounded-xl border border-dashed border-stone-200 bg-stone-50 px-4 py-5 text-center">
                <p className="text-[12px] font-bold text-stone-400">Sin eventos recientes</p>
                <p className="mt-0.5 text-[11px] text-stone-400">Los cambios de catalogo apareceran aqui.</p>
              </div>
            )}
          </div>
        </Card>

      </div>
    </div>
  );
}
