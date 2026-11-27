'use client';

import Link from 'next/link';
import { LoaderCircle, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { StatusBanner } from '@/components/ui/status-banner';
import { formatMoney as formatCurrency } from '@/lib/money-format';
import { formatReceiptNumber } from '@/lib/receipt-number';
import type { ThermalReceiptData } from '@/lib/thermal-receipt';
import { usePosWhatsappReceipt } from './hooks/usePosWhatsappReceipt';
import { receiptResultMessage } from './whatsapp-receipt.contracts';

export function PosWhatsappReceiptModal({
  lastReceipt,
  receiptWhatsappPhone,
  canonicalCustomerPhone,
  onReceiptWhatsappPhoneChange,
  onClose,
}: {
  lastReceipt: ThermalReceiptData;
  receiptWhatsappPhone: string;
  canonicalCustomerPhone?: string | null;
  onReceiptWhatsappPhoneChange: (phone: string) => void;
  onClose: () => void;
}) {
  const receipt = usePosWhatsappReceipt(lastReceipt.saleId, receiptWhatsappPhone, canonicalCustomerPhone);
  const session = !receipt.session.isError && !receipt.session.isFetching ? receipt.session.data : undefined;
  const physicalConnected = session?.enabled && session.connectionState === 'CONNECTED';
  return (
    <div
      className="fixed inset-0 z-50 bg-stone-950/38 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Solicitar comprobante por WhatsApp"
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      onClick={onClose}
    >
      <div className="flex min-h-full items-end justify-center p-0 sm:items-center sm:p-4">
        <div
          className="hide-scrollbar flex max-h-[88vh] w-full max-w-xl flex-col overflow-y-auto rounded-t-[1.65rem] border border-stone-200 bg-white shadow-[0_30px_80px_rgba(15,23,42,0.2)] sm:rounded-[1.7rem]"
          onClick={(event) => event.stopPropagation()}
          role="document"
        >
          <div className="sticky top-0 z-10 border-b border-stone-100 bg-white/96 px-4 py-3.5 backdrop-blur sm:px-5">
            <div className="mb-2 flex justify-center sm:hidden">
              <span className="h-1.5 w-14 rounded-full bg-stone-200" />
            </div>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-stone-500">Solicitar comprobante</p>
                <h2 className="mt-1 text-[1rem] font-semibold text-ink">WhatsApp interno · {formatReceiptNumber(lastReceipt.saleNumber)}</h2>
                <p className="mt-1 text-[12px] text-stone-500">
                  Solicitar registra el comprobante para aprobación; no lo envía ni activa funciones automáticas.
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar envío por WhatsApp"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 transition hover:border-brand-300 hover:bg-brand-50 hover:text-ink"
                onClick={onClose}
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>

          <div className="space-y-4 p-4 sm:p-5">
            <StatusBanner
              tone={physicalConnected ? 'info' : 'warning'}
              title={physicalConnected ? 'Canal global conectado físicamente' : 'Conexión del canal no verificada'}
              description="La conexión física no autoriza envíos. La vinculación y recepción se administran en Configuración."
            />
            <Link href="/settings#whatsapp" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-700">Configurar canal global y recepción</Link>
            {receipt.result ? <div role="status"><StatusBanner tone="warning" title="Estado de la solicitud" description={receiptResultMessage(receipt.result)} /></div> : null}

            <Card className="p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-ink">Cliente destino</p>
                  <p className="mt-1 hidden text-[13px] leading-6 text-stone-500 sm:block">
                    Confirma el teléfono registrado en la venta. Debe coincidir con el destinatario canónico; solicitar no significa enviar.
                  </p>
                </div>
                <Badge tone="success">{formatCurrency(lastReceipt.total)}</Badge>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <Field label="Número del cliente" required hint="Ejemplo: 3001234567 o +57 3001234567">
                  <Input
                    value={receiptWhatsappPhone}
                    onChange={(event) => onReceiptWhatsappPhoneChange(event.target.value)}
                    placeholder="3001234567"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full sm:w-auto"
                    onClick={() => void receipt.session.refetch()}
                    disabled={receipt.session.isFetching || receipt.pending}
                  >
                    {receipt.session.isFetching ? (
                      <>
                        <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
                        Actualizando
                      </>
                    ) : (
                      'Consultar conexión'
                    )}
                  </Button>
                </div>
              </div>
              {!receipt.canRequest && !receipt.result && !receipt.pending ? <p role="status" className="mt-3 text-xs text-stone-600">Se requiere conexión física verificada y coincidencia con el teléfono canónico del cliente. No enviado.</p> : null}

              <div className="mt-4 rounded-[1.15rem] border border-stone-200 bg-stone-50 px-3.5 py-3 text-[13px] text-stone-600">
                <div className="flex items-center justify-between gap-3">
                  <span>Comprobante</span>
                  <strong className="text-ink">{formatReceiptNumber(lastReceipt.saleNumber)}</strong>
                </div>
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span>Total</span>
                  <strong className="text-ink">{formatCurrency(lastReceipt.total)}</strong>
                </div>
              </div>
            </Card>
          </div>

          <div className="sticky bottom-0 z-10 border-t border-stone-200 bg-white/97 px-4 py-3 backdrop-blur sm:px-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="secondary" className="sm:w-auto" onClick={onClose}>
                Cerrar
              </Button>
              <Button
                type="button"
                className="border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 sm:w-auto"
                disabled={!receipt.canRequest}
                onClick={receipt.request}
              >
                {receipt.pending ? 'Registrando solicitud...' : 'Solicitar aprobación'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
