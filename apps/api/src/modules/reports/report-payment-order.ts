type ReportPayment = { paymentMethod: string; code?: string };

const priorities: Record<string, number> = {
  cash: 0, efectivo: 0, nequi: 1, bold: 2, transfer: 3, transferencia: 3,
};

/** Presentation only: unknown methods keep their relative order and original identity. */
export function orderReportPayments<T extends ReportPayment>(payments: readonly T[]): T[] {
  const rank = (payment: T) => priorities[(payment.code ?? payment.paymentMethod).trim().toLowerCase()] ?? 4;
  return [...payments].sort((left, right) => rank(left) - rank(right));
}
