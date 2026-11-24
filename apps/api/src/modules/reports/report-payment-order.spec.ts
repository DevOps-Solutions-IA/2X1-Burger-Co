import { orderReportPayments } from './report-payment-order';

describe('report payment order', () => {
  it('orders explicit codes/names without renaming card or losing historical methods', () => {
    const payments = [
      { paymentMethod: 'Tarjeta', total: 1 }, { paymentMethod: 'Historico', total: 2 },
      { paymentMethod: 'Transferencia', total: 3 }, { paymentMethod: 'Bold', total: 4 },
      { paymentMethod: 'Nequi', total: 5 }, { paymentMethod: 'Efectivo', total: 6 },
      { paymentMethod: 'Daviplata', total: 7 },
    ];
    const original = JSON.stringify(payments);
    expect(orderReportPayments(payments).map(row => row.paymentMethod))
      .toEqual(['Efectivo', 'Nequi', 'Bold', 'Transferencia', 'Tarjeta', 'Historico', 'Daviplata']);
    expect(JSON.stringify(payments)).toBe(original);
    expect(orderReportPayments([{ paymentMethod: 'Bold', code: 'card', total: 1 },
      { paymentMethod: 'Legacy label', code: 'cash', total: 2 }]).map(row => row.total)).toEqual([2, 1]);
  });
});
