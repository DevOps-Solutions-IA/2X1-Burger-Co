# Propuesta aditiva de combos e inventario

Estado: PROPUESTA, pendiente de autorizacion owner. No hay SQL generado ni cambio Prisma.

MIGRATION_REQUIRED=true

PROPOSED_MIGRATION_NAME=product_bundle_inventory_evidence

BASE_MIGRATION_FRONTIER=41

## Motivo verificado

Las recetas actuales referencian Ingredient. Papas, Coca-Cola y Pepsi existen como
Product DIRECT_STOCK. No hay una relacion tipada Product a Product ni una evidencia
de debitos por venta/linea que permita revertir exactamente los componentes originales.
Crear un combo activo con solo su receta de hamburguesas omitiria stock de acompanamientos.

## Schema delta propuesto, sujeto a revision tecnica

- ProductBundleVersion: producto padre, version unica por producto, hash, actor y fecha; historial preservado.
- ProductBundleComponent: version, producto hijo real y cantidad Decimal positiva; FK restrictivas y unicidad de componente por version. Inicialmente sin bundles anidados.
- OrderTicketItem/SaleItem: referencia/snapshot validado de composicion y version, opcionales para compatibilidad con registros previos.
- SaleInventoryDebit: venta, linea y movimiento original de inventario, recurso exacto, cantidad aplicada y clave durable unica.
- SaleInventoryReversal: debito original y contramovimiento enlazado, con unicidad que impida doble reversa.
- Relaciones, checks, indices y precision final deben revisarse antes de escribir SQL. No duplicar precio, stock, caja ni autoridad de pedidos.

## Datos y compatibilidad

DATA_BACKFILL=ninguno sobre evidencia financiera historica.

No reconstruir consumos antiguos con recetas actuales. Registros sin evidencia deben
mantener una politica explicita de revision, sin rellenar snapshots ficticios.

FORWARD_COMPATIBILITY=columnas opcionales y tablas nuevas; rutas existentes sin combos
mantienen su comportamiento hasta activar el soporte validado.

ROLLBACK_STRATEGY=rollback de aplicacion compatible y desactivacion de nuevos combos;
sin down-migration automatica y sin eliminar evidencia.

CANARY_IMPACT=solo PostgreSQL/local aislado; venta, servicio, conversion/reapertura,
recobro, stock insuficiente, replays, concurrencia y cambios posteriores de receta.
Ninguna accion productiva autorizada.

## Integracion minima requerida

Un solo resolvedor de requerimientos dentro de las autoridades existentes de
Sales/Orders/Inventario; precio padre unico, sin cobrar hijos adicionalmente ni
consumir receta padre y componentes a la vez. Locks deterministas, consumo/reversa
idempotentes y transaccion atomica stock/venta/caja/evidencia.

Cocina proyecta solo preparaciones; bebida fuera de su vista. Cierre mantiene el
detalle comercial y una base de calculo explicita sin duplicar la composicion canonica.

FILES_TO_CHANGE=prisma/schema.prisma, migracion nueva autorizada, modulos canonicamente
propietarios products/recipes/sales/orders/inventory y pruebas; POS/KDS/reportes solo
para el wiring necesario. Los archivos centrales requieren ownership serializado.

## Decision pendiente

Autorizar expresamente el diseno final, migracion aditiva 42, pruebas y aplicacion
SOLO LOCAL, preservando datos historicos y sin tocar produccion. Hasta entonces los
borradores MAXY FAMILY y COMBO 1 permanecen inactivos.
