'use client';

import { Button } from '@/components/ui/button';
import { formatMoney as formatCurrency } from '@/lib/money-format';
import { formatReceiptNumber } from '@/lib/receipt-number';
import type { ThermalReceiptData } from '@/lib/thermal-receipt';

type PosLastReceiptPanelProps = {
  receipt: ThermalReceiptData | null;
  onPrint: (receipt: ThermalReceiptData) => void | Promise<void>;
  onClose: () => void;
  printingEnabled?: boolean;
  printingIssue?: string;
  onRetryPrinting?: () => void;
};

export function PosLastReceiptPanel({
  receipt,
  onPrint,
  onClose,
  printingEnabled = true,
  printingIssue,
  onRetryPrinting,
}: PosLastReceiptPanelProps) {
  if (!receipt) {
    return null;
  }

  return (
    <div className="mt-4 rounded-[1.5rem] border border-stone-200 bg-white p-4" data-testid="pos-last-receipt-panel">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-ink">{formatReceiptNumber(receipt.saleNumber)}</p>
        </div>
        <div className="text-right">
          <p className="text-sm font-semibold text-ink">{formatCurrency(receipt.total)}</p>
        </div>
      </div>
      <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3" data-testid="pos-completed-sale-summary">
        <p className="text-xs font-semibold text-emerald-800">Venta finalizada · solo lectura</p>
        <dl className="mt-2 grid grid-cols-3 gap-2 text-center text-xs [overflow-wrap:anywhere]">
          <div><dt>Total</dt><dd className="font-bold">{formatCurrency(receipt.total)}</dd></div>
          <div><dt>Pagado</dt><dd className="font-bold">{formatCurrency(receipt.payments.reduce((sum,payment)=>sum+payment.amount,0))}</dd></div>
          <div><dt>Diferencia</dt><dd className="font-bold">{formatCurrency(receipt.total-receipt.payments.reduce((sum,payment)=>sum+payment.amount,0))}</dd></div>
        </dl>
        <dl className="mt-3 space-y-1 border-t border-emerald-200 pt-2 text-xs">
          <div className="flex justify-between gap-2"><dt>Productos</dt><dd>{formatCurrency(receipt.subtotal)}</dd></div>
          <div className="flex justify-between gap-2"><dt>Cargo</dt><dd>{formatCurrency(receipt.manualCharge ?? 0)}</dd></div>
          <div className="flex justify-between gap-2"><dt>Descuento</dt><dd>{formatCurrency(receipt.discount)}</dd></div>
          <div className="flex justify-between gap-2"><dt>Domicilio</dt><dd>{formatCurrency(receipt.deliveryFee ?? 0)}</dd></div>
        </dl>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="min-w-0"
          disabled={!printingEnabled}
          onClick={() => onPrint(receipt)}
        >
          Imprimir
        </Button>
        <Button type="button" size="sm" variant="secondary" className="min-w-0" onClick={onClose}>
          Cerrar
        </Button>
      </div>
      {!printingEnabled ? <p className="mt-2 text-xs text-stone-500">{printingIssue || 'La impresion termica esta desactivada. Revisala en Configuracion.'}</p> : null}
      {printingIssue && onRetryPrinting ? <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={onRetryPrinting}>Reintentar</Button> : null}
    </div>
  );
}
