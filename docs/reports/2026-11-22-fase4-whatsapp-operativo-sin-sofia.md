# Fase 4 — WhatsApp operativo, exclusivamente sin SOFIA

**Fecha:** 22 de noviembre de 2026 (Colombia).
**Rama:** `integration/preprod-unified-20261122`, PR #64.
**Ámbito:** seguridad, recepción, avisos de comanda y permisos; **ninguna función nueva ni activación de SOFIA**.

## Verificación efectuada

| Grupo | Pruebas | Resultado |
|---|---:|---|
| Guardas de salida WhatsApp, vencimientos, selección de grupo, política transaccional, transporte QR protegido, aviso SERVIDA | 133 | **PASS** |
| Notificación de clientes, idempotencia, caja/entrega y pipeline transaccional PostgreSQL | 20 | **PASS** |
| **Total** | **153** | **153 PASS, 0 FAIL** |
| Migraciones del ensayo PostgreSQL 16 | 42 | PASS |

Se utilizó `pos_global_adjustment_phase4_whatsapp_test` en contenedor creado y destruido exclusivamente para la prueba, puerto local aleatorio. Ejecución disponible mediante `bash infra/testing/phase4-whatsapp-non-sofia-rehearsal.sh`, junto con `/tmp/phase4-whatsapp-unit-20261122.log` y `/tmp/phase4-whatsapp-non-sofia-20261122.log` en el equipo autorizado.

El flujo actual diferencia:
- **TAKEAWAY / SERVIDA**: el cambio de estado de cocina es firme. El aviso `READY_FOR_PICKUP` solo se prepara si cumplen los controles del piloto. Cocina nunca revierte su transición porque WhatsApp no esté disponible.
- **DELIVERY / SERVIDA**: no se afirma falsamente `IN_TRANSIT`. El aviso `IN_TRANSIT` requiere transición logística y destinatario vigentes.
- Reintentos, fuentes históricas, números diferentes y texto alterado deben fallar de forma segura; la decisión `SENT` no se presume.
- SOFIA sigue desactivada; seleccionar grupo de cierre de caja no autoriza envío.

## Estado local comprobado sin manipular sesiones

En `inventory_local_kds_clean_test` se encontraron **0 filas de cuentas de proveedor verificadas** y **0 mensajes salientes de WhatsApp** al consultar los conteos de solo lectura. Esto **no demuestra** si el socket QR está conectado en este preciso momento; la base no sustituye la comprobación autenticada en la interfaz.

Los contenedores locales API/Web/PG permanecen activos. No se forzó desconexión ni reinicio, no se modificó la carpeta persistente de credenciales QR, no se habilitó `WHATSAPP_QR_ALLOW_REAL_SEND`, no se enviaron mensajes a clientes ni grupos y no se activó SOFIA.

## Condiciones restantes para aceptar el piloto real

1. Revisar desde Configuración → WhatsApp la conexión actual `CONNECTED` con el teléfono titular, sin cerrar sesión; reconciliarla con una cuenta proveedora verificada.
2. Confirmar **un único destinatario de pruebas** permitido y su vínculo/consentimiento, conservando solamente su hash en la configuración de piloto.
3. Autorizar de manera explícita el despacho transaccional de `READY_FOR_PICKUP` y `IN_TRANSIT`, sin relajar la última guarda del transporte ni las reglas de aprobación.
4. Hacer prueba supervisada de recogida y domicilio, doble clic, caducidad, recuperación tras reconexión, cero duplicados, verificación de recibo y trazabilidad.
5. Exigir CI específico `.github/workflows/phase4-whatsapp-receive-only-ci.yml` y CI general aprobados antes de publicación.

**Conclusión:** integración funcional **validada en aislamiento** y preparada para piloto; **aceptación de envío real pendiente**. **NO-GO para activación externa, `main` o producción** mientras faltan los controles anteriores. La futura Fase 8 mantiene **SOFIA exclusivamente**, sin mezclarla con esta fase.
