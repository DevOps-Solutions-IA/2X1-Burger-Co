import { PaymentMethodsService } from './payment-methods.service';
import type { PrismaService } from '../../prisma/prisma.service';

describe('operational payment method order', () => {
  it('returns active methods cash, nequi, bold, transfer without changing IDs or historical names', async () => {
    const rows = [
      { id: 'transfer-id', code: 'transfer', name: 'Transferencia' },
      { id: 'card-id', code: 'card', name: 'Tarjeta' },
      { id: 'bold-id', code: 'bold', name: 'Bold' },
      { id: 'nequi-id', code: 'nequi', name: 'Nequi' },
      { id: 'cash-id', code: 'cash', name: 'Efectivo' },
    ];
    const original = [...rows];
    const findMany = jest.fn().mockResolvedValue(rows);
    const service = new PaymentMethodsService({ paymentMethod: { findMany } } as unknown as PrismaService);
    const result = await service.findAll();
    expect(result.map(row => row.code)).toEqual(['cash', 'nequi', 'bold', 'transfer', 'card']);
    expect(result.find(row => row.code === 'card')).toEqual(rows[1]);
    expect(rows).toEqual(original);
    expect(findMany).toHaveBeenCalledWith({ where: { isActive: true }, orderBy: { name: 'asc' } });
  });
});
