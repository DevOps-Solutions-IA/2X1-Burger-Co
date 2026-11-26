import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DiningTableStatus, OrderTicketStatus, Prisma } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth-user.type';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { RealtimeService } from '../realtime/realtime.service';
import { AssignTableGroupDto } from './dto/assign-table-group.dto';
import { CreateDiningTableDto } from './dto/create-dining-table.dto';
import { CreateTableGroupDto } from './dto/create-table-group.dto';
import { CreateWaiterAssignmentDto } from './dto/create-waiter-assignment.dto';
import { UpdateDiningTableDto } from './dto/update-dining-table.dto';
import { UpdateTableGroupDto } from './dto/update-table-group.dto';
import { UpdateWaiterAssignmentDto } from './dto/update-waiter-assignment.dto';

const ACTIVE_ORDER_STATUSES: OrderTicketStatus[] = [
  OrderTicketStatus.OPEN,
  OrderTicketStatus.IN_PREPARATION,
  OrderTicketStatus.SERVED,
  OrderTicketStatus.PAYMENT_PENDING,
];

const groupIdentity = { id: true, name: true, area: true, color: true, isActive: true } as const;
const tableMembershipSelect = { select: { group: { select: groupIdentity } } } as const;

function tableView<T extends { groupMemberships: ReadonlyArray<{ group: { id: string; name: string; isActive: boolean } }>; groupId: string | null }>(table: T) {
  const { groupMemberships, ...rest } = table;
  const groups = groupMemberships.map((entry) => entry.group).sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }));
  const group = groups.find((item) => item.id === table.groupId && item.isActive) ?? groups.find((item) => item.isActive) ?? null;
  return { ...rest, groupId: group?.id ?? null, group, groups };
}

const waiterTableSelect = {
  id: true,
  label: true,
  area: true,
  groupId: true,
  groupMemberships: tableMembershipSelect,
  group: {
    select: {
      id: true,
      name: true,
      area: true,
      color: true,
      isActive: true,
    },
  },
  capacity: true,
  status: true,
  isActive: true,
  orderTickets: {
    where: {
      status: {
        in: ACTIVE_ORDER_STATUSES,
      },
    },
    select: {
      id: true,
      number: true,
      status: true,
      subtotal: true,
      updatedAt: true,
      createdById: true,
      assignedWaiterId: true,
      waiterNameSnapshot: true,
      waiterAccessNameSnapshot: true,
      assignedWaiter: {
        select: {
          id: true,
          fullName: true,
          accessName: true,
        },
      },
      _count: {
        select: {
          items: true,
        },
      },
    },
    orderBy: {
      openedAt: 'desc',
    },
    take: 1,
  },
} as const;

const tableGroupInclude = {
  memberships: { include: { table: { select: {
    id: true, label: true, area: true, status: true, isActive: true,
  } } } },
  assignments: {
    where: { isActive: true },
    include: {
      waiter: {
        select: {
          id: true,
          fullName: true,
          accessName: true,
          isActive: true,
        },
      },
    },
    orderBy: { assignedAt: 'desc' as const },
  },
} satisfies Prisma.TableGroupInclude;

function groupView<T extends { memberships: Array<{ table: { label: string } }> }>(group: T) {
  const { memberships, ...rest } = group;
  return { ...rest, tables: memberships.map((entry) => entry.table).sort((a, b) => a.label.localeCompare(b.label, 'es', { numeric: true, sensitivity: 'base' })) };
}

type TableAssignmentClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class TablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly realtimeService: RealtimeService,
  ) {}

  private isPrivilegedTableOperator(actor?: AuthUser) {
    return !actor || actor.roles.some((role) => ['admin', 'cashier', 'supervisor'].includes(role));
  }

  async hasAnyActiveWaiterAssignments(client: TableAssignmentClient = this.prisma) {
    const [groupAssignments, tableAssignments] = await Promise.all([
      client.waiterTableGroupAssignment.count({
        where: { isActive: true, tableGroup: { isActive: true } },
      }),
      client.waiterTableAssignment.count({
        where: { isActive: true, table: { isActive: true } },
      }),
    ]);

    return groupAssignments + tableAssignments > 0;
  }

  async findAssignedTableIdsForWaiter(
    waiterId: string,
    client: TableAssignmentClient = this.prisma,
  ) {
    const [groupAssignments, directAssignments, allActiveDirectAssignments] = await Promise.all([
      client.waiterTableGroupAssignment.findMany({
        where: {
          waiterId,
          isActive: true,
          tableGroup: { isActive: true },
        },
        select: {
          tableGroup: {
            select: {
              memberships: {
                where: { table: { isActive: true } },
                select: { tableId: true },
              },
            },
          },
        },
      }),
      client.waiterTableAssignment.findMany({
        where: {
          waiterId,
          isActive: true,
          table: { isActive: true },
        },
        select: { tableId: true },
      }),
      client.waiterTableAssignment.findMany({
        where: {
          isActive: true,
          table: { isActive: true },
        },
        select: {
          waiterId: true,
          tableId: true,
        },
      }),
    ]);

    const directTableOwner = new Map(
      allActiveDirectAssignments.map((assignment) => [assignment.tableId, assignment.waiterId]),
    );

    return new Set([
      ...directAssignments.map((assignment) => assignment.tableId),
      ...groupAssignments.flatMap((assignment) =>
        assignment.tableGroup.memberships
          .map((membership) => membership.tableId)
          .filter((tableId) => {
            const directOwnerId = directTableOwner.get(tableId);
            return !directOwnerId || directOwnerId === waiterId;
          }),
      ),
    ]);
  }

  async assertWaiterCanOperateTable(
    actor: AuthUser,
    tableId: string | null | undefined,
    client: TableAssignmentClient = this.prisma,
  ) {
    if (this.isPrivilegedTableOperator(actor) || !actor.roles.includes('waiter')) {
      return;
    }

    if (!tableId) {
      throw new BadRequestException('Meseros solo pueden guardar comandas asociadas a una mesa.');
    }

    const table = await client.diningTable.findUnique({
      where: { id: tableId },
      select: { id: true, isActive: true, status: true },
    });

    if (!table || !table.isActive || table.status === DiningTableStatus.OUT_OF_SERVICE) {
      throw new BadRequestException('La mesa no está disponible para operación.');
    }

    if (!(await this.hasAnyActiveWaiterAssignments(client))) {
      return;
    }

    const assignedTableIds = await this.findAssignedTableIdsForWaiter(actor.sub, client);
    if (!assignedTableIds.has(tableId)) {
      throw new ConflictException('No tienes esta mesa asignada. Consulta con el administrador.');
    }
  }

  async findWaiterView(actor?: AuthUser) {
    const where: Prisma.DiningTableWhereInput = {};

    if (!this.isPrivilegedTableOperator(actor) && actor?.roles.includes('waiter')) {
      if (await this.hasAnyActiveWaiterAssignments()) {
        const assignedTableIds = await this.findAssignedTableIdsForWaiter(actor.sub);
        if (!assignedTableIds.size) {
          return [];
        }
        where.id = { in: [...assignedTableIds] };
      }
    }

    const tables = await this.prisma.diningTable.findMany({
      where,
      select: waiterTableSelect,
      orderBy: [{ area: 'asc' }, { label: 'asc' }],
    });
    return tables.map(tableView);
  }

  async findAll() {
    const tables = await this.prisma.diningTable.findMany({
      include: {
        group: true,
        groupMemberships: tableMembershipSelect,
        orderTickets: {
          where: {
            status: {
              in: ACTIVE_ORDER_STATUSES,
            },
          },
          include: {
            table: true,
            assignedWaiter: {
              select: {
                id: true,
                fullName: true,
                accessName: true,
              },
            },
            items: {
              include: {
                product: true,
              },
            },
          },
          orderBy: {
            openedAt: 'desc',
          },
          take: 1,
        },
      },
      orderBy: [{ area: 'asc' }, { label: 'asc' }],
    });
    return tables.map(tableView);
  }

  async create(dto: CreateDiningTableDto, actorId: string) {
    if (dto.groupId) {
      await this.assertActiveTableGroup(dto.groupId);
    }

    const table = await this.prisma.diningTable.create({
      data: {
        label: dto.label.trim(),
        area: dto.area?.trim() || null,
        groupId: dto.groupId || null,
        groupMemberships: dto.groupId ? { create: { groupId: dto.groupId } } : undefined,
        capacity: dto.capacity,
        status: (dto.status as DiningTableStatus | undefined) ?? DiningTableStatus.FREE,
        isActive: dto.isActive ?? true,
        notes: dto.notes?.trim() || null,
      },
    });

    await this.auditService.log({
      userId: actorId,
      action: 'CREATE',
      module: 'tables',
      entity: 'dining_table',
      entityId: table.id,
      newValues: dto,
    });

    this.realtimeService.publishOperationalRefresh('tables');

    return table;
  }

  async update(id: string, dto: UpdateDiningTableDto, actorId: string) {
    const table = await this.prisma.diningTable.findUnique({
      where: { id },
      include: {
        orderTickets: {
          where: {
            status: {
              in: ACTIVE_ORDER_STATUSES,
            },
          },
        },
      },
    });

    if (!table) {
      throw new NotFoundException('No se encontró la mesa.');
    }

    if (table.orderTickets.length && (dto.status || dto.isActive === false)) {
      throw new BadRequestException('No puedes desactivar ni cambiar el estado de una mesa con comandas activas.');
    }

    if (dto.groupId) {
      await this.assertActiveTableGroup(dto.groupId);
    }

    const updated = await this.prisma.diningTable.update({
      where: { id },
      data: {
        label: dto.label?.trim(),
        area: dto.area === undefined ? undefined : dto.area.trim() || null,
        groupId: dto.groupId === undefined ? undefined : dto.groupId || null,
        groupMemberships: dto.groupId ? { connectOrCreate: { where: { tableId_groupId: { tableId: id, groupId: dto.groupId } }, create: { groupId: dto.groupId } } } : undefined,
        capacity: dto.capacity,
        status: dto.status as DiningTableStatus | undefined,
        isActive: dto.isActive,
        notes: dto.notes === undefined ? undefined : dto.notes.trim() || null,
      },
    });

    await this.auditService.log({
      userId: actorId,
      action: 'UPDATE',
      module: 'tables',
      entity: 'dining_table',
      entityId: updated.id,
      oldValues: table,
      newValues: dto,
    });

    this.realtimeService.publishOperationalRefresh('tables');

    return updated;
  }

  async deleteTable(id: string, actorId: string) {
    const table = await this.prisma.diningTable.findUnique({
      where: { id },
      include: {
        orderTickets: {
          select: {
            id: true,
            status: true,
          },
        },
        waiterAssignments: {
          select: {
            id: true,
          },
        },
      },
    });

    if (!table) {
      throw new NotFoundException('No se encontró la mesa.');
    }

    const activeOrders = table.orderTickets.filter((order) => ACTIVE_ORDER_STATUSES.includes(order.status));
    if (activeOrders.length) {
      throw new BadRequestException('No puedes eliminar una mesa con comandas activas. Cierra o cancela la comanda primero.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.waiterTableAssignment.deleteMany({ where: { tableId: id } });
      await tx.diningTable.delete({ where: { id } });
    });

    await this.auditService.log({
      userId: actorId,
      action: 'DELETE',
      module: 'tables',
      entity: 'dining_table',
      entityId: id,
      oldValues: table,
    });

    this.realtimeService.publishOperationalRefresh('tables');

    return { success: true, mode: 'deleted' as const };
  }

  async findTableGroups() {
    const groups = await this.prisma.tableGroup.findMany({
      include: tableGroupInclude,
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    return groups.map(groupView);
  }

  async createTableGroup(dto: CreateTableGroupDto, actorId: string) {
    const group = await this.prisma.$transaction(async (tx) => {
      const waiterIds = dto.waiterIds ?? [];
      const valid = await tx.user.count({ where: { id: { in: waiterIds }, isActive: true, roles: { some: { role: { name: 'waiter' } } } } });
      if (valid !== waiterIds.length) throw new BadRequestException('Uno o más meseros no están disponibles.');
      const created = await tx.tableGroup.create({
        data: {
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          area: dto.area?.trim() || null,
          color: dto.color?.trim() || null,
          isActive: dto.isActive ?? true,
          assignments: { create: waiterIds.map((waiterId) => ({ waiterId, assignedById: actorId, isActive: true })) },
        },
        include: tableGroupInclude,
      });
      await this.auditService.log({ userId: actorId, action: 'CREATE', module: 'tables', entity: 'table_group', entityId: created.id, newValues: dto }, tx);
      return created;
    });

    this.realtimeService.publishOperationalRefresh('tables');
    return groupView(group);
  }

  async updateTableGroup(id: string, dto: UpdateTableGroupDto, actorId: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_groups WHERE id = ${id} FOR UPDATE`;
      const current = await tx.tableGroup.findUnique({ where: { id }, include: tableGroupInclude });
      if (!current) throw new NotFoundException('No se encontró el grupo de mesas.');

      if (dto.tableIds !== undefined) {
        const existing = new Set(current.memberships.map((entry) => entry.tableId));
        const affected = [...new Set([...existing, ...dto.tableIds])].sort();
        if (affected.length) await tx.$queryRaw`SELECT id FROM dining_tables WHERE id IN (${Prisma.join(affected)}) ORDER BY id FOR UPDATE`;
        const additions = dto.tableIds.filter((tableId) => !existing.has(tableId)).sort();
        const valid = await tx.diningTable.count({ where: { id: { in: additions }, isActive: true, status: { not: DiningTableStatus.OUT_OF_SERVICE } } });
        if (valid !== additions.length) throw new BadRequestException('Una o más mesas no están disponibles.');
        const removed = [...existing].filter((tableId) => !dto.tableIds!.includes(tableId)).sort();
        await tx.diningTableGroupMembership.deleteMany({ where: { groupId: id, tableId: { in: removed } } });
        await tx.diningTable.updateMany({ where: { id: { in: removed }, groupId: id }, data: { groupId: null } });
        await tx.diningTableGroupMembership.createMany({ data: additions.map((tableId) => ({ groupId: id, tableId })), skipDuplicates: true });
        await tx.diningTable.updateMany({ where: { id: { in: additions }, groupId: null }, data: { groupId: id } });
      }
      if (dto.waiterIds !== undefined) {
        const valid = await tx.user.count({ where: { id: { in: dto.waiterIds }, isActive: true, roles: { some: { role: { name: 'waiter' } } } } });
        if (valid !== dto.waiterIds.length) throw new BadRequestException('Uno o más meseros no están disponibles.');
        const active = current.assignments;
        for (const entry of active.filter((item) => !dto.waiterIds!.includes(item.waiterId))) {
          await tx.waiterTableGroupAssignment.deleteMany({ where: { tableGroupId: id, waiterId: entry.waiterId, isActive: false } });
          await tx.waiterTableGroupAssignment.update({ where: { id: entry.id }, data: { isActive: false } });
        }
        for (const waiterId of dto.waiterIds.filter((item) => !active.some((entry) => entry.waiterId === item))) {
          await tx.waiterTableGroupAssignment.upsert({
            where: { waiterId_tableGroupId_isActive: { waiterId, tableGroupId: id, isActive: false } },
            create: { waiterId, tableGroupId: id, assignedById: actorId, isActive: true },
            update: { isActive: true, assignedById: actorId, assignedAt: new Date() },
          });
        }
      }
      const updated = await tx.tableGroup.update({
        where: { id },
        data: {
          name: dto.name?.trim(),
          description: dto.description === undefined ? undefined : dto.description.trim() || null,
          area: dto.area === undefined ? undefined : dto.area.trim() || null,
          color: dto.color === undefined ? undefined : dto.color.trim() || null,
          isActive: dto.isActive,
          updatedAt: new Date(),
        },
        include: tableGroupInclude,
      });
      await this.auditService.log({ userId: actorId, action: 'UPDATE', module: 'tables', entity: 'table_group', entityId: updated.id, oldValues: current, newValues: dto }, tx);
      return updated;
    });

    this.realtimeService.publishOperationalRefresh('tables');
    return groupView(updated);
  }

  async deactivateTableGroup(id: string, actorId: string) {
    return this.deleteTableGroup(id, actorId);
  }

  async deleteTableGroup(id: string, actorId: string) {
    const group = await this.prisma.tableGroup.findUnique({
      where: { id },
      include: {
        memberships: { select: { tableId: true } },
        assignments: { select: { id: true } },
      },
    });

    if (!group) {
      throw new NotFoundException('No se encontró el grupo de mesas.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_groups WHERE id = ${id} FOR UPDATE`;
      await tx.waiterTableGroupAssignment.deleteMany({
        where: { tableGroupId: id },
      });
      await tx.diningTable.updateMany({
        where: { groupId: id },
        data: { groupId: null },
      });
      await tx.tableGroup.delete({ where: { id } });
    });

    await this.auditService.log({
      userId: actorId,
      action: 'DELETE',
      module: 'tables',
      entity: 'table_group',
      entityId: id,
      oldValues: group,
      newValues: { detachedTables: group.memberships.map((membership) => membership.tableId) },
    });

    this.realtimeService.publishOperationalRefresh('tables');
    return { success: true, mode: 'deleted' as const };
  }

  async assignTableGroup(tableId: string, dto: AssignTableGroupDto, actorId: string) {
    const table = await this.prisma.diningTable.findUnique({ where: { id: tableId } });
    if (!table) {
      throw new NotFoundException('No se encontró la mesa.');
    }

    if (dto.groupId) {
      await this.assertActiveTableGroup(dto.groupId);
    }

    const updated = await this.prisma.diningTable.update({
      where: { id: tableId },
      data: {
        groupId: dto.groupId || null,
        groupMemberships: dto.groupId ? { connectOrCreate: { where: { tableId_groupId: { tableId, groupId: dto.groupId } }, create: { groupId: dto.groupId } } } : { deleteMany: table.groupId ? { groupId: table.groupId } : { groupId: { in: [] } } },
      },
      include: { group: true },
    });

    await this.auditService.log({
      userId: actorId,
      action: 'ASSIGN_GROUP',
      module: 'tables',
      entity: 'dining_table',
      entityId: tableId,
      oldValues: { groupId: table.groupId },
      newValues: { groupId: dto.groupId || null },
    });

    this.realtimeService.publishOperationalRefresh('tables');
    return updated;
  }

  async addTableToGroup(groupId: string, tableId: string, actorId: string) {
    await this.assertActiveTableGroup(groupId);
    await this.assertActiveTable(tableId);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_groups WHERE id = ${groupId} FOR UPDATE`;
      const group = await tx.tableGroup.findUnique({ where: { id: groupId } });
      if (!group?.isActive) throw new BadRequestException('El grupo de mesas no existe o está inactivo.');
      await tx.$queryRaw`SELECT id FROM dining_tables WHERE id = ${tableId} FOR UPDATE`;
      const table = await tx.diningTable.findUnique({ where: { id: tableId } });
      if (!table?.isActive || table.status === DiningTableStatus.OUT_OF_SERVICE) throw new BadRequestException('La mesa no está disponible.');
      await tx.diningTableGroupMembership.createMany({ data: [{ groupId, tableId }], skipDuplicates: true });
      await tx.diningTable.updateMany({ where: { id: tableId, groupId: null }, data: { groupId } });
    });
    await this.auditService.log({ userId: actorId, action: 'ADD_GROUP_MEMBERSHIP', module: 'tables', entity: 'dining_table', entityId: tableId, newValues: { groupId } });
    this.realtimeService.publishOperationalRefresh('tables');
    return this.prisma.diningTable.findUniqueOrThrow({ where: { id: tableId }, include: { group: true } });
  }

  async removeTableFromGroup(groupId: string, tableId: string, actorId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_groups WHERE id = ${groupId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM dining_tables WHERE id = ${tableId} FOR UPDATE`;
      await tx.diningTableGroupMembership.deleteMany({ where: { groupId, tableId } });
      await tx.diningTable.updateMany({ where: { id: tableId, groupId }, data: { groupId: null } });
    });
    await this.auditService.log({ userId: actorId, action: 'REMOVE_GROUP_MEMBERSHIP', module: 'tables', entity: 'dining_table', entityId: tableId, oldValues: { groupId } });
    this.realtimeService.publishOperationalRefresh('tables');
    return this.prisma.diningTable.findUniqueOrThrow({ where: { id: tableId }, include: { group: true } });
  }

  async findWaiterAssignments() {
    const [groupAssignments, tableAssignments] = await Promise.all([
      this.prisma.waiterTableGroupAssignment.findMany({
        include: {
          waiter: { select: { id: true, fullName: true, accessName: true, isActive: true } },
          tableGroup: { include: tableGroupInclude },
          assignedBy: { select: { id: true, fullName: true } },
        },
        orderBy: [{ isActive: 'desc' }, { assignedAt: 'desc' }],
      }),
      this.prisma.waiterTableAssignment.findMany({
        include: {
          waiter: { select: { id: true, fullName: true, accessName: true, isActive: true } },
          table: true,
          assignedBy: { select: { id: true, fullName: true } },
        },
        orderBy: [{ isActive: 'desc' }, { assignedAt: 'desc' }],
      }),
    ]);

    return [
      ...groupAssignments.map((assignment) => ({ ...assignment, tableGroup: groupView(assignment.tableGroup), scope: 'GROUP' as const })),
      ...tableAssignments.map((assignment) => ({ ...assignment, scope: 'TABLE' as const })),
    ];
  }

  async findMyWaiterAssignments(actor: AuthUser) {
    const [assignments, tableIds, globalAssignmentsActive] = await Promise.all([
      this.findWaiterAssignments(),
      this.findAssignedTableIdsForWaiter(actor.sub),
      this.hasAnyActiveWaiterAssignments(),
    ]);

    return {
      assignments: assignments.filter((assignment) => assignment.waiterId === actor.sub),
      tableIds: [...tableIds],
      globalAssignmentsActive,
    };
  }

  async createWaiterAssignment(dto: CreateWaiterAssignmentDto, actorId: string) {
    const waiter = await this.assertWaiterUser(dto.waiterId);

    if (dto.scope === 'GROUP') {
      if (!dto.tableGroupId) {
        throw new BadRequestException('Selecciona un grupo para asignarlo al mesero.');
      }
      await this.assertActiveTableGroup(dto.tableGroupId);

      const assignment = await this.replaceGroupAssignment(dto.tableGroupId, dto.waiterId, actorId, dto.isActive ?? true);

      await this.auditService.log({
        userId: actorId,
        action: 'REPLACE_WAITER_GROUP_ASSIGNMENT',
        module: 'tables',
        entity: 'waiter_table_group_assignment',
        entityId: assignment.id,
        newValues: { ...dto, waiterName: waiter.fullName },
      });

      this.realtimeService.publishOperationalRefresh('tables');
      return { ...assignment, scope: 'GROUP' as const };
    }

    if (!dto.tableId) {
      throw new BadRequestException('Selecciona una mesa para asignarla al mesero.');
    }
    await this.assertActiveTable(dto.tableId);

    const assignment = await this.replaceTableAssignment(dto.tableId, dto.waiterId, actorId, dto.isActive ?? true);

    await this.auditService.log({
      userId: actorId,
      action: 'ASSIGN_WAITER_TABLE',
      module: 'tables',
      entity: 'waiter_table_assignment',
      entityId: assignment.id,
      newValues: { ...dto, waiterName: waiter.fullName },
    });

    this.realtimeService.publishOperationalRefresh('tables');
    return { ...assignment, scope: 'TABLE' as const };
  }

  /** Eligible active staff for one table; direct overrides group, group permits
   * multiple participants, no allocations means the available waiter team.
   * Only safe identity fields leave this method.
   */
  async findEligibleWaitersForTable(tableId: string, client: TableAssignmentClient = this.prisma) {
    const table = await client.diningTable.findUnique({
      where: { id: tableId },
      select: { id: true, isActive: true, status: true },
    });
    if (!table || !table.isActive || table.status === DiningTableStatus.OUT_OF_SERVICE) {
      throw new BadRequestException('La mesa no está disponible para asignar un mesero.');
    }
    const direct = await client.waiterTableAssignment.findMany({
      where: { tableId, isActive: true },
      select: { waiterId: true },
    });
    const fromGroup = !direct.length
      ? await client.waiterTableGroupAssignment.findMany({
          where: { tableGroup: { isActive: true, memberships: { some: { tableId } } }, isActive: true },
          select: { waiterId: true },
        }) : [];
    const chosen = [...new Set((direct.length ? direct : fromGroup).map((entry) => entry.waiterId))];
    // Global assignment mode is restrictive: never offer an unrelated waiter
    // for an unallocated table while some other table is already allocated.
    if (!chosen.length && await this.hasAnyActiveWaiterAssignments(client)) return [];
    return client.user.findMany({
      where: {
        isActive: true,
        roles: { some: { role: { name: 'waiter' } } },
        ...(chosen.length ? { id: { in: chosen } } : {}),
      },
      select: { id: true, fullName: true, accessName: true },
      orderBy: { fullName: 'asc' },
    });
  }

  /** Add a participant without replacing the group's existing active waiters.
   * Legacy replaceGroupAssignment remains exclusive for older callers.
   */
  async addGroupParticipant(tableGroupId: string, waiterId: string, actorId: string) {
    const waiter = await this.assertWaiterUser(waiterId);
    await this.assertActiveTableGroup(tableGroupId);
    const assignment = await this.prisma.$transaction(async (tx) => {
      // Serializes simultaneous additions and avoids unique-key collisions.
      await tx.$queryRawUnsafe('SELECT id FROM table_groups WHERE id = $1 FOR UPDATE', tableGroupId);
      const existing = await tx.waiterTableGroupAssignment.findFirst({
        where: { tableGroupId, waiterId, isActive: true },
      });
      if (existing) return existing;
      const inactive = await tx.waiterTableGroupAssignment.findFirst({
        where: { tableGroupId, waiterId, isActive: false },
      });
      if (inactive) return tx.waiterTableGroupAssignment.update({
        where: { id: inactive.id },
        data: { isActive: true, assignedAt: new Date(), assignedById: actorId },
      });
      return tx.waiterTableGroupAssignment.create({
        data: { tableGroupId, waiterId, assignedById: actorId, isActive: true },
      });
    });
    await this.auditService.log({
      userId: actorId, action: 'ADD_WAITER_GROUP_PARTICIPANT',
      module: 'tables', entity: 'waiter_table_group_assignment',
      entityId: assignment.id,
      newValues: { waiterId, tableGroupId, waiterName: waiter.fullName },
    });
    this.realtimeService.publishOperationalRefresh('tables');
    return assignment;
  }

  async replaceGroupAssignment(tableGroupId: string, waiterId: string, actorId: string, isActive = true) {
    await this.assertWaiterUser(waiterId);
    await this.assertActiveTableGroup(tableGroupId);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_groups WHERE id = ${tableGroupId} FOR UPDATE`;
      if (isActive) {
        const groupAssignmentsToDeactivate = await tx.waiterTableGroupAssignment.findMany({
          where: {
            tableGroupId,
            isActive: true,
            waiterId: { not: waiterId },
          },
          select: { id: true, waiterId: true, tableGroupId: true },
        });

        for (const assignment of groupAssignmentsToDeactivate) {
          await tx.waiterTableGroupAssignment.deleteMany({
            where: {
              waiterId: assignment.waiterId,
              tableGroupId: assignment.tableGroupId,
              isActive: false,
            },
          });
          await tx.waiterTableGroupAssignment.update({
            where: { id: assignment.id },
            data: { isActive: false },
          });
        }

      }

      const activeAssignment = await tx.waiterTableGroupAssignment.findFirst({
        where: {
          waiterId,
          tableGroupId,
          isActive: true,
        },
      });

      if (activeAssignment) {
        return tx.waiterTableGroupAssignment.update({
          where: { id: activeAssignment.id },
          data: {
            isActive,
            assignedById: actorId,
            assignedAt: new Date(),
          },
          include: {
            waiter: { select: { id: true, fullName: true, accessName: true, isActive: true } },
            tableGroup: true,
            assignedBy: { select: { id: true, fullName: true } },
          },
        });
      }

      return tx.waiterTableGroupAssignment.create({
        data: {
          waiterId,
          tableGroupId,
          isActive,
          assignedById: actorId,
        },
        include: {
          waiter: { select: { id: true, fullName: true, accessName: true, isActive: true } },
          tableGroup: true,
          assignedBy: { select: { id: true, fullName: true } },
        },
      });
    });
  }

  async replaceTableAssignment(tableId: string, waiterId: string, actorId: string, isActive = true) {
    await this.assertWaiterUser(waiterId);
    await this.assertActiveTable(tableId);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM dining_tables WHERE id = ${tableId} FOR UPDATE`;
      if (isActive) {
        const tableAssignmentsToDeactivate = await tx.waiterTableAssignment.findMany({
          where: {
            tableId,
            isActive: true,
            waiterId: { not: waiterId },
          },
          select: { id: true, waiterId: true, tableId: true },
        });

        for (const assignment of tableAssignmentsToDeactivate) {
          await tx.waiterTableAssignment.deleteMany({
            where: {
              waiterId: assignment.waiterId,
              tableId: assignment.tableId,
              isActive: false,
            },
          });
          await tx.waiterTableAssignment.update({
            where: { id: assignment.id },
            data: { isActive: false },
          });
        }
      }

      const activeAssignment = await tx.waiterTableAssignment.findFirst({
        where: {
          waiterId,
          tableId,
          isActive: true,
        },
      });

      if (activeAssignment) {
        return tx.waiterTableAssignment.update({
          where: { id: activeAssignment.id },
          data: {
            isActive,
            assignedById: actorId,
            assignedAt: new Date(),
          },
          include: {
            waiter: { select: { id: true, fullName: true, accessName: true, isActive: true } },
            table: true,
            assignedBy: { select: { id: true, fullName: true } },
          },
        });
      }

      return tx.waiterTableAssignment.create({
        data: {
          waiterId,
          tableId,
          isActive,
          assignedById: actorId,
        },
        include: {
          waiter: { select: { id: true, fullName: true, accessName: true, isActive: true } },
          table: true,
          assignedBy: { select: { id: true, fullName: true } },
        },
      });
    });
  }

  async updateWaiterAssignment(scope: 'GROUP' | 'TABLE', id: string, dto: UpdateWaiterAssignmentDto, actorId: string) {
    if (scope === 'GROUP') {
      const current = await this.prisma.waiterTableGroupAssignment.findUnique({ where: { id } });
      if (!current) {
        throw new NotFoundException('No se encontró la asignación.');
      }

      if (dto.isActive === true) {
        const updated = await this.replaceGroupAssignment(current.tableGroupId, current.waiterId, actorId, true);
        await this.logAssignmentUpdate(actorId, scope, id, current, dto);
        return { ...updated, scope };
      }

      const updated = await this.prisma.$transaction(async (tx) => {
        if (dto.isActive === false) {
          await tx.waiterTableGroupAssignment.deleteMany({
            where: {
              id: { not: id },
              waiterId: current.waiterId,
              tableGroupId: current.tableGroupId,
              isActive: false,
            },
          });
        }

        return tx.waiterTableGroupAssignment.update({
          where: { id },
          data: { isActive: dto.isActive },
        });
      });
      await this.logAssignmentUpdate(actorId, scope, id, current, dto);
      return { ...updated, scope };
    }

    const current = await this.prisma.waiterTableAssignment.findUnique({ where: { id } });
    if (!current) {
      throw new NotFoundException('No se encontró la asignación.');
    }

    if (dto.isActive === true) {
      const updated = await this.replaceTableAssignment(current.tableId, current.waiterId, actorId, true);
      await this.logAssignmentUpdate(actorId, scope, id, current, dto);
      return { ...updated, scope };
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.isActive === false) {
        await tx.waiterTableAssignment.deleteMany({
          where: {
            id: { not: id },
            waiterId: current.waiterId,
            tableId: current.tableId,
            isActive: false,
          },
        });
      }

      return tx.waiterTableAssignment.update({
        where: { id },
        data: { isActive: dto.isActive },
      });
    });
    await this.logAssignmentUpdate(actorId, scope, id, current, dto);
    return { ...updated, scope };
  }

  async deactivateWaiterAssignment(scope: 'GROUP' | 'TABLE', id: string, actorId: string) {
    return this.updateWaiterAssignment(scope, id, { isActive: false }, actorId);
  }

  private async logAssignmentUpdate(
    actorId: string,
    scope: 'GROUP' | 'TABLE',
    id: string,
    oldValues: unknown,
    dto: UpdateWaiterAssignmentDto,
  ) {
    await this.auditService.log({
      userId: actorId,
      action: 'UPDATE_WAITER_ASSIGNMENT',
      module: 'tables',
      entity: scope === 'GROUP' ? 'waiter_table_group_assignment' : 'waiter_table_assignment',
      entityId: id,
      oldValues,
      newValues: dto,
    });

    this.realtimeService.publishOperationalRefresh('tables');
  }

  private async assertActiveTableGroup(groupId: string) {
    const group = await this.prisma.tableGroup.findUnique({ where: { id: groupId } });
    if (!group || !group.isActive) {
      throw new BadRequestException('El grupo de mesas no existe o está inactivo.');
    }
    return group;
  }

  private async assertActiveTable(tableId: string) {
    const table = await this.prisma.diningTable.findUnique({ where: { id: tableId } });
    if (!table || !table.isActive || table.status === DiningTableStatus.OUT_OF_SERVICE) {
      throw new BadRequestException('La mesa no existe o está inactiva.');
    }
    return table;
  }

  private async assertWaiterUser(waiterId: string) {
    const waiter = await this.prisma.user.findUnique({
      where: { id: waiterId },
      include: { roles: { include: { role: true } } },
    });

    if (!waiter || !waiter.isActive || !waiter.roles.some(({ role }) => role.name === 'waiter')) {
      throw new BadRequestException('Solo puedes asignar mesas a usuarios activos con rol mesero.');
    }

    return waiter;
  }
}
