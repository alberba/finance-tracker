# Sincronización

El camino de un campo se lee en el código: la entrada de cada entidad en
`src/lib/server/sync/entity-registry.ts` (con su mitad compartida en `command-schemas.ts`) ata
Comando, tabla, repositorio, colección y ejemplo de contrato, y
`tests/integration/server/round-trip/entity-contract.test.ts` comprueba cada campo. Aquí queda solo
lo que el código no cuenta: el patrón, dos decisiones y la concurrencia entre pestañas.

## Patrón por entidad

El `State` guarda cada entidad tal como la define el servidor, con su id, en una sola colección;
las demás la referencian por ese id. «Por tipo», «por año», «del año activo» o el nombre visible
son lecturas derivadas, nunca listas paralelas guardadas. La celda de presupuesto no tiene id
propio en el dominio: su clave es categoría, año y mes (su fila sí lleva id y versión en el
`State`, para direccionarla).

Escribir es una intención por verbo (`src/lib/client/*-write.ts` y `movement-commands.ts`): el id
se fija al aceptar en el store y el comando se reconstruye desde el estado vivo al publicar. Una
referencia es un id (#624): quien referencia una entidad recién creada espera solo a que su
`create` aterrice en la cola de esta pestaña, nunca a resolverla en una caché ni a su
confirmación. La versión de una edición o borrado es la que la entidad llevaba en el `State` al
aceptar la acción. Si falta el id requerido, la intención devuelve `false` y el store muestra el
fallo; si el id no existe en el servidor, el rechazo salta por la vía actual de la
sincronización. Reordenar categorías publica un `update` de `sortOrder` por categoría que cambia:
el servidor no tiene comando de orden en bloque.

**La Operación va aplanada en el cliente.** En el `State`, un movimiento de inversión lleva
`side`, `units`, `unitPrice`, `fee` e `instrumentId` como campos propios (el `symbol` es una
lectura derivada del instrumento para mostrarlo, nunca un dato guardado). Solo
`src/lib/operation.ts` (#623) aplana y anida. Por encima del repositorio la Operación habla
`units`/`unitPrice` en números; las columnas `quantity` (texto) y `price_minor` no cambian y su
traducción vive solo en el repositorio de movimientos. La ADR 0002 manda sobre el comando, no
sobre la memoria, y los campos opcionales representan una operación incompleta que la escritura
conserva omitiendo `operation`. Su lado puede ser `buy`, `sell` u `opening` (el movimiento de
apertura: títulos ya tenidos, coste en el precio e importe cero).

**Un objetivo de patrimonio sin fila no existe.** El catálogo de slots (títulos, orden y grupo)
vive en `SLOTS` (`src/domain/goals/view-model.ts`); un slot sin fila del servidor se lee como no
definido y no cuenta en los ritmos ni en el Dashboard. No se inventan importes.

## Concurrencia entre pestañas

Cola de comandos, generaciones de publicación e intenciones durables viven en una sola base de
IndexedDB por usuario (`src/lib/client/outbox.ts`). IndexedDB serializa sus transacciones entre
pestañas, y esa es la única exclusión: no hay Web Locks ni candados de página. Por eso todo lo
que debe ser atómico frente a otra pestaña ocurre dentro de una transacción de esa base, nunca
tras una lectura previa: publicar un comando junto a la generación del movimiento o al paso de
su intención, retirar un comando confirmado y avanzar su paso, o comprobar que una regla no tiene
ya un pendiente para ese vencimiento.

Un comando se reconstruye siempre desde el estado actual, nunca desde una instantánea guardada.
La generación persistida por movimiento hace que una continuación tardía (un vínculo a una
cotización, una confirmación recurrente) o la otra pestaña no pise una edición ni resucite un
borrado.

La caché del modelo de lectura vive en otra base y es reconstruible: las confirmaciones se
incorporan a ella antes de retirar el comando. Si algo se interrumpe entre medias, el mismo
comando (mismo `commandId` y contenido) queda para un reenvío idempotente; solo un contenido
nuevo o un reintento explícito tras un rechazo definitivo usan un `commandId` nuevo, conservando
la identidad de la entidad.

ADR 0003 rebasa contra la versión, no contra una edición posterior. Por eso las escrituras de una
misma regla recurrente se publican en orden de aceptación y ninguna sale mientras otra anterior
siga sin resolver. Cada módulo detalla sus garantías en su cabecera: `movement-publication.ts`,
`durable-intents.ts`, `instrument-link.ts`, `recurring-write.ts` y `recurring-rule-write.ts`.

## Fuera de la cadena: la copia JSON

Exportación e importación recorren las colecciones del registro: la exportación aplica el gancho
`projectExportRow` de la entrada cuando la copia difiere de la fila (la `operation` del
movimiento), y la importación recrea cada colección con el constructor de filas de su entidad en
`src/pages/api/data/import.ts`, donde un campo nuevo de la copia sí se añade a mano.
`tests/integration/server/api/data-export-import.test.ts` (`seedFullDataset`) comprueba que exportar
→ importar → exportar no pierde nada: rellena el campo nuevo en la semilla.

## Tocar el tipo de movimiento

Añadir o cambiar un tipo (`income`, `expense`, `investment`, `saving`…) afecta además a sitios que
el compilador no siempre marca. Tras `bun run check`, busca el tipo con `grep -rn` en:

- `src/lib/finance-core.ts` y `src/neon/dashboard/view-model.ts`: totales y patrimonio.
- `src/domain/transactions/registry.ts`, `src/neon/entry/` (tipos de la hoja de alta,
  `entry-types.ts`) y `src/neon/sections/transactions/`: etiquetas y formulario.
- `src/stores/recurring.ts` y `src/domain/recurring/pending.ts`: reglas y pendientes.
- `src/data/demo-seed.ts` (y regenerar `src/data/demo-bootstrap.json` con `bunx tsx scripts/generate-demo-bootstrap.ts`) y `src/lib/client/webmcp.ts`.
- `tests/unit/finance-core.test.ts` y `tests/unit/neon-dashboard-view-model.test.ts`.
