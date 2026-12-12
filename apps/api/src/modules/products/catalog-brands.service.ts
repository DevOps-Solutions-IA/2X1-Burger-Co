import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ProductBrand } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

export function normalizeBrandName(name: string) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('es-CO')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
function validateName(raw: string) {
  const name = raw.normalize('NFC').trim().replace(/\s+/gu, ' ');
  const normalizedName = normalizeBrandName(name);
  if (!normalizedName || name.length > 80) throw new BadRequestException('Indica un nombre de marca válido.');
  return { name, normalizedName };
}
@Injectable()
export class CatalogBrandsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}
  list() {
    return this.prisma.catalogBrand.findMany({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });
  }
  async create(name: string, actorId: string) {
    const data = validateName(name);
    try {
      return await this.prisma.$transaction(async tx => {
        const row = await tx.catalogBrand.create({ data });
        await this.audit.log({ userId: actorId, module: 'products', entity: 'catalog_brand', entityId: row.id,
          action: 'CREATE', newValues: row }, tx);
        return row;
      });
    } catch (error) { this.handleDuplicate(error); }
  }
  async update(id: string, dto: { name?: string; isActive?: boolean; expectedRevision: number }, actorId: string) {
    try {
      return await this.prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "catalog_brands" WHERE id = ${id} FOR UPDATE`;
        const before = await tx.catalogBrand.findUnique({ where: { id } });
        if (!before) throw new NotFoundException('Marca no encontrada.');
        if (before.revision !== dto.expectedRevision) throw new ConflictException('La marca cambió. Recarga antes de guardar.');
        // Default brands remain available to legacy clients and default product creation.
        if (before.legacyBrand && dto.isActive === false) throw new BadRequestException('Las cinco marcas originales deben permanecer activas por compatibilidad.');
        const row = await tx.catalogBrand.update({ where: { id }, data: {
          ...(dto.name === undefined ? {} : validateName(dto.name)), isActive: dto.isActive, revision: { increment: 1 },
        } });
        await this.audit.log({ userId: actorId, module: 'products', entity: 'catalog_brand', entityId: id,
          action: 'UPDATE', oldValues: before, newValues: row }, tx);
        return row;
      });
    } catch (error) { this.handleDuplicate(error); }
  }
  private handleDuplicate(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException('Ya existe una marca con ese nombre.');
    }
    throw error;
  }
}

/** Explicit selection is transactional. Existing inactive assignments survive ordinary edits. */
export async function resolveCatalogBrandSelection(
  tx: Prisma.TransactionClient, selection: string,
  previous?: { brand: ProductBrand; catalogBrandId: string | null },
): Promise<{ brand: ProductBrand; catalogBrandId: string | null }> {
  await tx.$queryRaw`SELECT id FROM "catalog_brands" WHERE id = ${selection} FOR SHARE`;
  const row = await tx.catalogBrand.findUnique({ where: { id: selection } });
  if (!row || (!row.isActive && previous?.catalogBrandId !== row.id)) {
    throw new BadRequestException('Selecciona una marca activa y válida.');
  }
  return { brand: row.legacyBrand ?? ProductBrand.OTHER, catalogBrandId: row.legacyBrand ? null : row.id };
}
