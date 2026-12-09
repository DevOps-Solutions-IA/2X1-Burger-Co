import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api';
import type { ThermalReceiptData } from '@/lib/thermal-receipt';
import {
  getPosPaymentTotal,
  hasInvalidPosPayments,
  isPosMoneyAmount,
  parsePaymentAmount,
  parseReceivedAmount,
  toPosMoneyCents,
} from '../pos.helpers';
import type {
  ActiveOrder,
  CompletedSale,
  OrderType,
  PaymentMethod,
  PaymentRow,
} from '../pos.types';

type UsePosCheckoutOrchestratorParams = {
  activeOrderId: string | null;
  orderType: OrderType;
  deliveryCanCheckout: boolean;
  persistOrder: () => Promise<ActiveOrder>;
  orderNotes: string;
  payments: PaymentRow[];
  paymentMethodMap: Map<string, PaymentMethod>;
  createReceiptData: (sale: CompletedSale) => ThermalReceiptData;
  onReceiptReady: (receipt: ThermalReceiptData) => void;
  resetWorkspace: () => void;
  clearWorkspaceContext: () => void;
  removeSettledActiveOrder: (orderId: string) => void;
  refreshOperationalInBackground: () => void;
};

export function usePosCheckoutOrchestrator({
  activeOrderId,
  orderType,
  deliveryCanCheckout,
  persistOrder,
  orderNotes,
  payments,
  paymentMethodMap,
  createReceiptData,
  onReceiptReady,
  resetWorkspace,
  clearWorkspaceContext,
  removeSettledActiveOrder,
  refreshOperationalInBackground,
}: UsePosCheckoutOrchestratorParams) {
  return useMutation({
    retry: false,
    mutationFn: async () => {
      if (!activeOrderId) {
        throw new Error('No hay una comanda activa para cobrar.');
      }
      if (orderType === 'DELIVERY' && !deliveryCanCheckout) {
        throw new Error('Calcula un domicilio válido antes de cobrar.');
      }
      if (hasInvalidPosPayments(payments, paymentMethodMap)) {
        throw new Error('Revisa el método y los montos de cada pago antes de cobrar.');
      }

      const savedOrder = await persistOrder();
      const paymentTotal = getPosPaymentTotal(payments);
      if (savedOrder.id !== activeOrderId || !Number.isSafeInteger(savedOrder.revision) || !isPosMoneyAmount(Number(savedOrder.subtotal)) ||
        toPosMoneyCents(paymentTotal) !== toPosMoneyCents(Number(savedOrder.subtotal))) {
        throw new Error('El total guardado cambió. Revisa el pago antes de cobrar.');
      }

      return apiFetch<{ order: ActiveOrder; sale: CompletedSale }>(`/orders/${activeOrderId}/checkout`, {
        method: 'POST',
        body: JSON.stringify({
          expectedRevision: savedOrder.revision,
          payments: payments.map((payment) => ({
            paymentMethodId: payment.paymentMethodId,
            amount: parsePaymentAmount(payment.amount),
            receivedAmount:
              paymentMethodMap.get(payment.paymentMethodId)?.code === 'cash'
                ? payment.receivedAmount.trim() ? parseReceivedAmount(payment.receivedAmount) : parsePaymentAmount(payment.amount)
                : undefined,
          })),
          notes: orderNotes || undefined,
        }),
      });
    },
    onSuccess: (response) => {
      removeSettledActiveOrder(response.order.id);
      onReceiptReady(createReceiptData(response.sale));
      toast.success('Comanda cobrada y mesa liberada');
      resetWorkspace();
      clearWorkspaceContext();
      refreshOperationalInBackground();
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No pudimos cobrar la comanda. Revisa pagos y vuelve a intentar.'),
  });
}
