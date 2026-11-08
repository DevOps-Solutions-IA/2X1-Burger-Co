'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { formatMoney as formatCurrency } from '@/lib/money-format';
import type {
  DeliveryLocationSuggestion,
  DeliveryPricingEstimate,
  DeliveryResolvedLocation,
} from './pos.types';

export type DeliveryVisualState = {
  label: string;
  message?: string;
  toneClass: string;
  badgeClass: string;
  statusLabel: string;
};

type PosDeliveryPanelProps = {
  showDeliveryDetails: boolean;
  deliveryVisualState: DeliveryVisualState;
  deliveryPrimaryWarning: string | null;
  deliveryShouldShowFee: boolean;
  deliveryPricingEstimate: DeliveryPricingEstimate | null;
  deliveryFeeValue: number;
  deliveryFinalFeeLabel: string;
  deliveryDistanceLabel: string;
  deliveryEtaLabel: string;
  deliveryZoneDisplay: string;
  deliveryStatus: string;
  deliveryCanCheckout: boolean;
  deliveryIsCalculating: boolean;
  deliveryReference: string;
  deliveryNeighborhood: string;
  deliverySearchQuery: string;
  selectedDeliveryLocation: DeliveryResolvedLocation | null;
  deliveryLocationSuggestions: DeliveryLocationSuggestion[];
  deliveryLocationSearchIsFetching: boolean;
  deliveryLocationSearchUnavailable?: boolean;
  resolveDeliveryLocationPending: boolean;
  customerName: string;
  customerPhone: string;
  customerLookupFullName?: string | null;
  customerLookupFetched: boolean;
  onRequestDeliveryEstimate: () => void;
  onCustomerNameChange: (value: string) => void;
  onCustomerPhoneChange: (value: string) => void;
  onCustomerPhoneBlur: () => void;
  onDeliveryReferenceChange: (value: string) => void;
  onDeliveryNeighborhoodChange: (value: string) => void;
  onSelectDeliverySuggestion: (suggestion: DeliveryLocationSuggestion) => void;
  onConfirmDeliveryCoordinates: (latitude: number, longitude: number) => void;
};

export function PosDeliveryPanel({
  showDeliveryDetails,
  deliveryVisualState,
  deliveryPrimaryWarning,
  deliveryShouldShowFee,
  deliveryPricingEstimate,
  deliveryFeeValue,
  deliveryFinalFeeLabel,
  deliveryDistanceLabel,
  deliveryEtaLabel,
  deliveryZoneDisplay,
  deliveryStatus,
  deliveryCanCheckout,
  deliveryIsCalculating,
  deliveryReference,
  deliveryNeighborhood,
  deliverySearchQuery,
  selectedDeliveryLocation,
  deliveryLocationSuggestions,
  deliveryLocationSearchIsFetching,
  deliveryLocationSearchUnavailable = false,
  resolveDeliveryLocationPending,
  customerName,
  customerPhone,
  customerLookupFullName,
  customerLookupFetched,
  onRequestDeliveryEstimate,
  onCustomerNameChange,
  onCustomerPhoneChange,
  onCustomerPhoneBlur,
  onDeliveryReferenceChange,
  onDeliveryNeighborhoodChange,
  onSelectDeliverySuggestion,
  onConfirmDeliveryCoordinates,
}: PosDeliveryPanelProps) {
  const [latitudeText, setLatitudeText] = useState('');
  const [longitudeText, setLongitudeText] = useState('');
  const latitude = Number(latitudeText.trim());
  const longitude = Number(longitudeText.trim());
  const validCoordinates = Boolean(deliveryReference.trim() && latitudeText.trim() && longitudeText.trim() &&
    Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180);
  return (
    <>
      {showDeliveryDetails ? (
        <div
          className={`relative overflow-hidden rounded-2xl border-l-[5px] bg-white shadow-sm ${deliveryVisualState.toneClass}`}
          data-testid="pos-delivery-panel"
        >
        <div className="p-4">
          <div className="flex items-start justify-between gap-4" data-testid="pos-delivery-result">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-full px-3 py-0.5 text-[10px] font-black uppercase tracking-[0.14em] ${deliveryVisualState.badgeClass}`}
                  data-testid="pos-delivery-status-badge"
                >
                  {deliveryVisualState.label}
                </span>
                <span className="sr-only" data-testid="pos-delivery-pricing-status">
                  {deliveryVisualState.statusLabel}
                </span>
                {deliveryShouldShowFee && deliveryPricingEstimate?.suggestedFee != null && deliveryFeeValue !== deliveryPricingEstimate.suggestedFee ? (
                  <span className="text-[11px] text-stone-400 line-through tabular-nums" data-testid="pos-delivery-suggested-fee">
                    {formatCurrency(deliveryPricingEstimate.suggestedFee)}
                  </span>
                ) : null}
              </div>
              <p className="mt-2 break-words text-[13px] font-semibold leading-5 text-stone-600" data-testid="pos-delivery-message">
                {deliveryVisualState.message}
              </p>
              {deliveryPrimaryWarning ? (
                <p className="mt-2 inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800" data-testid="pos-delivery-warning">
                  {deliveryPrimaryWarning}
                </p>
              ) : (
                <p className="sr-only" data-testid="pos-delivery-warning">Sin advertencias</p>
              )}
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-stone-400">Tarifa</p>
              <p
                className={`mt-1 text-[22px] font-black tabular-nums leading-none tracking-tight ${deliveryStatus === 'LOCAL_FREE' ? 'text-emerald-600' : 'text-ink'}`}
                data-testid="pos-delivery-final-fee"
              >
                {deliveryFinalFeeLabel}
              </p>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-4 gap-1.5">
            <div className="rounded-xl bg-stone-50 px-2.5 py-2 text-center" data-testid="pos-delivery-distance">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">{deliveryDistanceLabel}</p>
              <p className="mt-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-stone-400">km</p>
            </div>
            <div className="rounded-xl bg-stone-50 px-2.5 py-2 text-center" data-testid="pos-delivery-eta">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-ink">{deliveryEtaLabel}</p>
              <p className="mt-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-stone-400">min</p>
            </div>
            <div className="rounded-xl bg-stone-50 px-2.5 py-2 text-center truncate" data-testid="pos-delivery-coverage">
              <p className="text-[10px] font-bold text-ink truncate">{deliveryZoneDisplay}</p>
              <p className="mt-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-stone-400">zona</p>
            </div>
            <div className="rounded-xl bg-stone-50 px-2.5 py-2 text-center">
              <p className={`text-[10px] font-bold ${deliveryCanCheckout ? 'text-emerald-600' : 'text-red-600'}`}>
                {deliveryCanCheckout ? 'OK' : 'No'}
              </p>
              <span className="sr-only" data-testid="pos-delivery-can-checkout">
                {deliveryCanCheckout ? 'Habilitado' : 'Checkout bloqueado'}
              </span>
              <p className="mt-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-stone-400">checkout</p>
            </div>
          </div>
        </div>

        <div className="border-t border-stone-100 px-4 py-2.5 flex items-center justify-between gap-3" data-testid="pos-delivery-estimate-button">
          <span
            className="text-[10px] font-semibold uppercase tracking-[0.12em] text-stone-400"
            data-testid="pos-delivery-calculating"
          >
            {deliveryIsCalculating ? 'Calculando...' : deliveryPricingEstimate ? 'Ultima estimacion' : 'Sin estimar'}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="rounded-lg border-stone-200 bg-white text-[11px] font-bold text-stone-700 hover:bg-stone-100"
            onClick={onRequestDeliveryEstimate}
            disabled={deliveryIsCalculating || !deliveryReference.trim()}
            data-testid="pos-delivery-recalculate"
          >
            {deliveryIsCalculating ? '...' : 'Calcular domicilio'}
          </Button>
        </div>
        </div>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="min-w-0 rounded-[1.25rem] border border-stone-200 bg-white p-4">
          <Field label="Cliente">
            <Input
              className="h-11 rounded-2xl border-stone-300 bg-stone-50 px-4"
              value={customerName}
              onChange={(event) => onCustomerNameChange(event.target.value)}
              data-testid="pos-delivery-customer-name"
            />
          </Field>
        </div>
        <div className="min-w-0 rounded-[1.25rem] border border-stone-200 bg-white p-4">
          <Field label="Teléfono" hint={customerLookupFullName ? 'Cliente encontrado' : undefined}>
            <Input
              className="h-11 rounded-2xl border-stone-300 bg-stone-50 px-4"
              value={customerPhone}
              onChange={(event) => onCustomerPhoneChange(event.target.value)}
              onBlur={onCustomerPhoneBlur}
              data-testid="pos-delivery-phone"
            />
          </Field>
          {customerLookupFullName ? (
            <p className="mt-1 text-[11px] font-medium text-emerald-600">✓ {customerLookupFullName}</p>
          ) : customerLookupFetched && customerPhone.length >= 10 ? (
            <p className="mt-1 text-[11px] text-stone-500">Cliente nuevo — se guardará al abrir el pedido</p>
          ) : null}
        </div>
      </div>

      {showDeliveryDetails ? (
        <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-[1.25rem] border border-stone-200 bg-white p-4 md:col-span-2">
          <Field label="Dirección del cliente" hint="Ej: Carrera 22 #10-15, barrio Condados." required>
            <Input
              className="h-11 rounded-2xl border-stone-300 bg-stone-50 px-4"
              value={deliveryReference}
              onChange={(event) => onDeliveryReferenceChange(event.target.value)}
              data-testid="pos-delivery-reference"
            />
          </Field>
          <div className="mt-3 rounded-2xl border border-stone-100 bg-stone-50/70 p-3" data-testid="pos-delivery-google-search">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-stone-500">
                Dirección sugerida
              </p>
              <span className="text-[10px] font-semibold text-stone-400">
                {deliveryLocationSearchIsFetching ? 'Buscando...' : selectedDeliveryLocation ? 'Seleccionada' : 'Direcciones'}
              </span>
            </div>
            {selectedDeliveryLocation?.formattedAddress ? (
              <div className="mt-2 rounded-xl border border-emerald-100 bg-emerald-50 px-3 py-2" data-testid="pos-delivery-place-selected">
                <p className="text-[12px] font-bold text-emerald-900">{selectedDeliveryLocation.formattedAddress}</p>
                <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-emerald-700">
                  {selectedDeliveryLocation.provider === 'coordinates' ? 'Punto confirmado por el operador' : 'Ubicación verificada por el proveedor'}
                </p>
              </div>
            ) : deliveryLocationSuggestions.length ? (
              <div className="mt-2 grid gap-2" data-testid="pos-delivery-suggestions">
                {deliveryLocationSuggestions.map((suggestion) => (
                  <button
                    key={suggestion.placeId}
                    type="button"
                    className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-left hover:border-emerald-300 hover:bg-emerald-50"
                    onClick={() => onSelectDeliverySuggestion(suggestion)}
                    disabled={resolveDeliveryLocationPending}
                    data-testid="pos-delivery-suggestion"
                  >
                    <span className="block text-[12px] font-bold text-ink">{suggestion.mainText}</span>
                    <span className="block text-[10px] font-semibold text-stone-500">{suggestion.secondaryText}</span>
                  </button>
                ))}
              </div>
            ) : deliverySearchQuery.length >= 3 && !deliveryLocationSearchIsFetching ? (
              <p className="mt-2 text-[11px] font-semibold text-stone-500" data-testid="pos-delivery-no-suggestions">
                {deliveryLocationSearchUnavailable
                  ? 'La búsqueda de direcciones no está disponible. Reintenta antes de cotizar.'
                  : 'Sin una dirección precisa. Incluye vía, número y ciudad; no se cotiza con el centro de la ciudad.'}
              </p>
            ) : (
              <p className="mt-2 text-[11px] font-semibold text-stone-500">
                Escribe al menos 3 caracteres para buscar una dirección.
              </p>
            )}
          </div>
          <details className="mt-3 border-t border-stone-200 pt-3">
            <summary className="cursor-pointer text-[12px] font-bold text-stone-600">Usar coordenadas confirmadas del cliente</summary>
            <p className="mt-2 text-[11px] text-stone-500">Solo el punto de entrega confirmado con el cliente. La tarifa se calcula con la ruta real, no manualmente.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Latitud"><Input inputMode="decimal" value={latitudeText} onChange={event => setLatitudeText(event.target.value)} data-testid="pos-delivery-latitude" /></Field>
              <Field label="Longitud"><Input inputMode="decimal" value={longitudeText} onChange={event => setLongitudeText(event.target.value)} data-testid="pos-delivery-longitude" /></Field>
            </div>
            <Button type="button" variant="secondary" className="mt-3" disabled={!validCoordinates}
              onClick={() => onConfirmDeliveryCoordinates(latitude, longitude)} data-testid="pos-delivery-confirm-point">Confirmar punto de entrega</Button>
          </details>
        </div>
        <div className="rounded-[1.25rem] border border-stone-200 bg-white p-4">
          <Field label="Barrio o sector">
            <Input
              className="h-11 rounded-2xl border-stone-300 bg-stone-50 px-4"
              value={deliveryNeighborhood}
              onChange={(event) => onDeliveryNeighborhoodChange(event.target.value)}
              placeholder="Ej: Alborada, Condados"
              data-testid="pos-delivery-neighborhood"
            />
          </Field>
        </div>
        <div className="sr-only" data-testid="pos-delivery-address">{deliveryReference}</div>
        </div>
      ) : null}
    </>
  );
}
