'use client';

import { ReceiptText, ShoppingCart, Store, WalletCards } from 'lucide-react';
import { MetricCard } from '@/components/ui/metric-card';
import { StatStrip } from '@/components/ui/stat-strip';
import { formatNumber } from '@/lib/format';
import { formatMoney as formatCurrency } from '@/lib/money-format';

type PosOperationalMetricsProps = {
  isCashOpen: boolean;
  activeOrdersCount: number;
  occupiedTablesCount: number;
  saleTotal: number | null;
  hasActiveOrder: boolean;
  completed?: boolean;
};

export function PosOperationalMetrics({
  isCashOpen,
  activeOrdersCount,
  occupiedTablesCount,
  saleTotal,
  hasActiveOrder,
  completed = false,
}: PosOperationalMetricsProps) {
  const adaptiveCard = 'max-xl:min-h-0 sm:max-xl:p-3 max-xl:[&_p]:whitespace-normal';
  return (
    <>
      <StatStrip
        className="sm:hidden"
        label="Resumen operativo del punto de venta"
        items={[
          { label: 'Caja', value: isCashOpen ? 'Abierta' : 'Cerrada', tone: isCashOpen ? 'success' : 'danger' },
          { label: 'Comandas', value: formatNumber(activeOrdersCount), tone: 'brand' },
          { label: 'Mesas ocupadas', value: formatNumber(occupiedTablesCount), tone: 'neutral' },
          { label: completed ? 'Última venta' : 'Total actual', value: saleTotal === null ? '—' : formatCurrency(saleTotal), tone: 'ink' },
        ]}
      />
      <div className="hidden gap-2 sm:grid sm:gap-3 md:grid-cols-4 xl:gap-4">
      <MetricCard
        compact
        className={adaptiveCard}
        label="Caja"
        value={isCashOpen ? 'Abierta' : 'Cerrada'}
        hint={isCashOpen ? 'Lista para operar' : 'Abre caja antes de vender'}
        icon={<WalletCards className="h-5 w-5" />}
        accent={isCashOpen ? 'success' : 'danger'}
      />
      <MetricCard
        compact
        className={adaptiveCard}
        label="Comandas"
        value={`${formatNumber(activeOrdersCount)} abiertas`}
        hint="Pedidos en curso"
        icon={<ReceiptText className="h-5 w-5" />}
        accent="brand"
      />
      <MetricCard
        compact
        className={adaptiveCard}
        label="Mesas ocupadas"
        value={formatNumber(occupiedTablesCount)}
        hint="Mesas con consumo en sala"
        icon={<Store className="h-5 w-5" />}
        accent="ink"
      />
      <MetricCard
        compact
        className={adaptiveCard}
        label={completed ? "Última venta" : "Total actual"}
        value={saleTotal === null ? '—' : formatCurrency(saleTotal)}
        hint={completed ? 'Venta finalizada' : hasActiveOrder ? 'Subtotal de la comanda activa' : 'Total del borrador actual'}
        icon={<ShoppingCart className="h-5 w-5" />}
        accent="success"
      />
      </div>
    </>
  );
}
