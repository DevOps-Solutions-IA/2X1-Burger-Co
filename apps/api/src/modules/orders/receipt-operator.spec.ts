import { resolveReceiptOperator } from './receipt-operator';

describe('canonical receipt staff attribution', () => {
  it('retains the waiter snapshot, not the cashier who collected the table bill', () => {
    expect(resolveReceiptOperator({ type: 'DINE_IN', waiterNameSnapshot: 'Original waiter',
      assignedWaiter: { fullName: 'Renamed waiter' }, createdBy: { fullName: 'Table opener' } },
    { fullName: 'Cashier' })).toEqual({ label: 'Mesero', name: 'Original waiter' });
  });

  it('uses the assigned waiter when a legacy table ticket has no snapshot', () => {
    expect(resolveReceiptOperator({ type: 'DINE_IN', assignedWaiter: { fullName: 'Assigned waiter' } },
      { fullName: 'Cashier' })).toEqual({ label: 'Mesero', name: 'Assigned waiter' });
  });

  it.each(['COUNTER', 'TAKEAWAY', 'DELIVERY'])('uses the sale cashier for %s, never a stale waiter assignment', type => {
    expect(resolveReceiptOperator({ type, waiterNameSnapshot: 'Unrelated waiter', createdBy: { fullName: 'Opener' } },
      { fullName: 'Sale cashier' })).toEqual({ label: 'Cajero', name: 'Sale cashier' });
  });

  it('supports direct sales without a ticket', () => {
    expect(resolveReceiptOperator(null, { fullName: 'Direct cashier' }))
      .toEqual({ label: 'Cajero', name: 'Direct cashier' });
  });

  it('does not mislabel a historical table creator as a verified waiter', () => {
    expect(resolveReceiptOperator({ type: 'DINE_IN', createdBy: { fullName: 'Historical creator' } },
      { fullName: 'Cashier' })).toEqual({ label: 'Atendio', name: 'Historical creator' });
  });

  it('uses only persisted ticket attribution for an unpaid delivery receipt', () => {
    expect(resolveReceiptOperator({ type: 'DELIVERY', createdBy: { fullName: 'Order creator' } }))
      .toEqual({ label: 'Atendio', name: 'Order creator' });
  });

  it('omits missing identity rather than inventing an employee or using the current session', () => {
    expect(resolveReceiptOperator({ type: 'DINE_IN', waiterNameSnapshot: '  ' })).toBeNull();
    expect(resolveReceiptOperator(null, { fullName: '' })).toBeNull();
    expect(resolveReceiptOperator()).toBeNull();
  });
});
