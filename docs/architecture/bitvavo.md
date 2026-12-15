# Bitvavo: importación inicial y sincronización

El recorrido vive en Configuración → Conexiones → Bitvavo, con sync activo. Los movimientos
importados se consultan en Inversión → Movimientos.

La persona selecciona una cuenta EUR propia, fecha inicial y zona IANA, y entrega una clave de
una cuenta normal con **solo lectura**. Se consulta únicamente `GET /v2/account/history`.
El servidor valida la clave antes de guardar API key y secreto juntos con AES-256-GCM en
`integration_credentials`; usa la misma clave de cifrado versionada que Stock Events
(`DATA_ENCRYPTION_KEY`, obligatoria en el servidor). Ninguna respuesta, bootstrap o exportación
incluye las credenciales.

La vista previa se guarda en `bitvavo_previews` y tiene una identidad propia. Confirmar envía esa
identidad y las resoluciones de duplicados; no admite una selección libre de operaciones. Toda
coincidencia aproximada exige elegir expresamente entre crear o vincular. Un movimiento manual
solo puede vincularse una vez dentro de una vista previa. La vista queda invalidada al cambiar
la configuración; un reintento parcial conserva las mismas resoluciones.

La lectura contable de cada operación sigue el contrato de `docs/research/bitvavo-contract.md`.
Otras divisas, tipos y contratos incoherentes aparecen como incompatibles, con el tipo nombrado si
no es compra o venta (depósito, retirada…). No se infieren precios y se conservan las cifras que
envía Bitvavo.

`transactions.remote_operation` conserva identidad, instante, zona, fecha/hora local, lado,
símbolo, cantidad, precio, comisión e importe exactos. `external_id` es único por usuario. El
detalle de inversión mantiene los valores numéricos existentes para los cálculos de la app;
la proyección conserva también los datos remotos exactos, visibles en «Ver operación Bitvavo».
Los repositorios rechazan el borrado y los cambios financieros de estos movimientos. Declaración,
descripción y categoría siguen siendo locales. El instrumento se casa por (símbolo, «cripto»)
entre los de la persona y, si no hay uno, se crea sin consultar ningún proveedor (ADR 0012).

Cada operación se escribe junto a su detalle, revisión y cambio de sync en un lote atómico. Una
reserva por usuario excluye importaciones y cambios de configuración concurrentes, y se renueva
entre operaciones. Una caída deja el cursor sin avanzar; los movimientos completados se reconocen
por identidad externa al reintentar. Las revisiones y el bootstrap permiten que otros clientes
vean los cambios. La primera importación consulta el rango completo configurado.

## Sincronización (#191)

Tras la primera importación el panel deja de ofrecer la vista previa y muestra la sincronización:
estado, último intento, última sincronización correcta y los contadores creadas, actualizadas, sin
cambios y omitidas (`bitvavo_connections.last_*`). «Sincronizar ahora» vuelve a leer desde el
cursor menos un solapamiento de 7 días y clasifica cada operación por su `external_id`: nueva,
corregida o igual. Una corrección reescribe los campos financieros y la proyección local; conserva
declaración, descripción, categoría, cuenta y vínculo con el instrumento. El cursor es el mayor
instante remoto del rango y solo avanza en la escritura final, junto con las omitidas y el
resultado; un fallo entre operaciones registra el intento como fallido y el reintento reconoce lo
ya aplicado.

Las operaciones incompatibles se guardan en `bitvavo_skipped` solo con identidad, instante y
motivo. «Reintentar omitidas» amplía el rango hasta la más antigua y vuelve a consultar Bitvavo;
nunca reproduce un payload guardado. Un rango completo sustituye las omitidas que cubre.

La reserva de `bitvavo_connections` impide dos sincronizaciones, importaciones o cambios de
configuración a la vez; vive en la base de datos porque varias instancias pueden atender al mismo
usuario. Los límites de frecuencia, `Retry-After`/reset y el backoff siguen en el `Schedule` del
cliente HTTP. Una clave rechazada (401/403) deja la conexión en «Requiere atención»; guardar una
clave nueva la limpia sin tocar cursor ni movimientos. Con la conexión hecha, la clave es opcional
al guardar ajustes.

Adelantar la fecha inicial anula el cursor para traer el historial anterior; retrasarla no borra
nada. La cuenta vinculada queda fija tras la primera importación. Cambiar la zona horaria
rematerializa fecha y hora de cada movimiento importado desde `executedAt` (UTC), de forma
idempotente si se interrumpe. Desconectar borra configuración, clave, vistas previas y omitidas;
los movimientos se conservan y una reconexión los reconoce por su identidad.

`integration_audit_events` registra configuración, lectura de la clave, sincronización y
desconexión con su resultado y, como mucho, contadores o el mensaje saneado; nunca secretos ni
datos remotos.
