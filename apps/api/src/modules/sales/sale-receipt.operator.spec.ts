import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import * as renderer from '../orders/delivery-receipt.renderer';
import { SalesService } from './sales.service';

describe('sale receipt staff projection (no database writes)', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(['DINE_IN', 'COUNTER'] as const)('projects only staff names and renders the canonical %s actor', async type => {
    const sale = {
      number: 'POS-TEST-1', soldAt: new Date('2026-11-05T03:00:00Z'), status: 'PAID',
      channel: type === 'DINE_IN' ? 'MESA' : 'MOSTRADOR',
      orderTicket: { type, waiterNameSnapshot: 'Snapshot waiter', assignedWaiter: { fullName: 'Current waiter' },
        createdBy: { fullName: 'Ticket creator' } },
      createdBy: { fullName: 'Sale cashier' },
      items: [{ product: { name: 'Test product' }, quantity: 1, unitPrice: 35000, totalPrice: 35000 }],
      subtotal: 68000, manualCharge: 33000, discount: 0, deliveryFee: 0, total: 68000,
      payments: [{ paymentMethod: { name: 'Cash' }, amount: 68000 }],
    };
    const findUnique = jest.fn().mockResolvedValue(sale);
    const prisma = { sale: { findUnique }, setting: { findMany: jest.fn().mockResolvedValue([]) } };
    const render = jest.spyOn(renderer, 'renderSaleReceiptPdf').mockResolvedValue(Buffer.from('%PDF-test'));
    const service = new SalesService(prisma as unknown as PrismaService, {} as AuditService);
    await service.generateReceiptPdf('sale-test');
    const query = findUnique.mock.calls[0]![0];
    expect(query.include.createdBy).toEqual({ select: { fullName: true } });
    expect(query.include.orderTicket.include.createdBy).toEqual({ select: { fullName: true } });
    expect(query.include.orderTicket.include.assignedWaiter).toEqual({ select: { fullName: true } });
    expect(render).toHaveBeenCalledWith(expect.objectContaining({
      operator: type === 'DINE_IN' ? { label: 'Mesero', name: 'Snapshot waiter' }
        : { label: 'Cajero', name: 'Sale cashier' },
      total: 68000, manualCharge: 33000, itemsSubtotal: 35000,
    }));
    expect(JSON.stringify(query)).not.toMatch(/password|accessCode|sessionVersion|email/);
  });
});
