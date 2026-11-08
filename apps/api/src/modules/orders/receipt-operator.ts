export type ReceiptOperator = { label: 'Mesero' | 'Cajero' | 'Atendio'; name: string };

type Staff = { fullName?: string | null } | null;
type TicketStaff = {
  type?: string;
  waiterNameSnapshot?: string | null;
  assignedWaiter?: Staff;
  createdBy?: Staff;
};

export function resolveReceiptOperator(
  ticket?: TicketStaff | null,
  saleCreator?: Staff,
): ReceiptOperator | null {
  const name = (value?: string | null) => value?.trim() || null;
  if (ticket?.type === 'DINE_IN') {
    const waiter = name(ticket.waiterNameSnapshot) ?? name(ticket.assignedWaiter?.fullName);
    if (waiter) return { label: 'Mesero', name: waiter };
    const creator = name(ticket.createdBy?.fullName) ?? name(saleCreator?.fullName);
    return creator ? { label: 'Atendio', name: creator } : null;
  }
  const cashier = name(saleCreator?.fullName);
  if (cashier) return { label: 'Cajero', name: cashier };
  const creator = name(ticket?.createdBy?.fullName);
  if (creator) return { label: 'Atendio', name: creator };
  return null;
}
