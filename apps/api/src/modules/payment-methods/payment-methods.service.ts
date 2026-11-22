import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class PaymentMethodsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    const methods = await this.prisma.paymentMethod.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
    const priority = new Map(['cash', 'nequi', 'bold', 'transfer'].map((code, index) => [code, index]));
    return [...methods].sort((a, b) =>
      (priority.get(a.code) ?? 4) - (priority.get(b.code) ?? 4) || a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id),
    );
  }
}
