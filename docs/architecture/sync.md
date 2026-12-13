# Camino de un campo en sync

Un campo nuevo o cambiado cruza estos ficheros, en este orden. Si un campo falta en uno de
ellos, se pierde o el comando se rechaza; #205 fue un constructor que no lo llevaba.

## Ida: de la UI a D1

1. **Comando del movimiento**: las intenciones de `src/lib/client/movement-commands.ts`
   (`publishMovementCreate` / `publishMovementUpdate` / `publishMovementRemove` y sus
   equivalentes en lote) reciben el id del movimiento fijado al aceptar la acción. Inversión,
   Movimientos, confirmación de pendientes y `Vincular movimientos` usan la misma conversión
   (`buildMovementData`) y publicación. Cada comando se construye releyendo el movimiento
   actual del estado vivo —nunca una lista antes/después— y se escribe junto a su
   **generación persistida** en una sola transacción de IndexedDB de la cola
   (`src/lib/client/movement-publication.ts`): así una edición o un borrado posterior —también
   desde otra pestaña, sin Web Locks— no se sobrescribe con una instantánea antigua, y la
   continuación tardía de un vínculo o una confirmación recurrente no resucita un movimiento
   borrado. Su promesa termina al publicar, antes de que el servidor confirme:
   - Las referencias viajan por su id y nada más (#624): no se resuelve ninguna en la caché.
     Si el alta referenciada aún está aterrizando en la cola de esta pestaña se espera a que
     aterrice en la cola (orden FIFO, sin esperar confirmación del servidor); si el servidor
     no conoce el id, rechaza el comando y el rechazo se muestra por la vía actual. El comando
     solo se omite si falta el id requerido (cuenta vacía o destino ausente en ahorro/inversión).
   - Resuelve el instrumento de la operación por su identidad (símbolo visible + mercado,
     #622): si el símbolo tecleado no existe aún, crea el Instrumento (catálogo compartido +
     ficha de la persona, sin consultar a ningún proveedor) y encola ese alta antes que el
     movimiento que lo referencia. `instrumentId` es siempre el id del catálogo —Comando, fila,
     `State`, exportación e importación—; ya no hay traducción entre el id de la ficha y el del
     catálogo. Un id provisional recién creado se resuelve en el servidor contra el alta de su
     ficha ya aplicada cuando otro dispositivo creó el mismo (símbolo, mercado) primero.
   - Prioriza la moneda propia, sin convertir importes, y envía hora y declarado para cualquier tipo.
   - Incluye la operación anidada solo con compra/venta/apertura explícita y títulos/precio finitos presentes.
     Una operación insuficiente se omite para conservar la previa en D1 o en un alta aún en cola. Cambiar a un tipo distinto
     de inversión envía `null`, eliminando solo la operación.
   - Envía `accountingMonth` (1-12) solo cuando el mes elegido difiere del de la fecha; si no,
     `null` y el mes sigue a la fecha. Es ya el mismo número que `Transaction.month` (ADR 0008):
     la proyección (`projectSyncState`) lo copia tal cual y, si es `null`, lo deriva de `date`.
   - Envía `destinationAccountId` en un ahorro (cuenta de efectivo, obligatoria) y en una inversión
     (cuenta de inversión donde queda el instrumento, **obligatoria en toda operación**, #622).
     Si el destino consta pero no se puede resolver, el comando se omite hasta que resuelva; en
     una inversión sin destino no se publica. En los demás tipos va `null`, que borra el destino
     al cambiar de tipo; pasar de ahorro a inversión o al revés tampoco lo arrastra. El servidor
     lo exige de efectivo en un ahorro y de inversión en una inversión, y la tabla lo impone con
     un CHECK para las inversiones. La proyección lo devuelve a `Transaction.destinationAccountId`
     solo en esos dos tipos. Al atribuir una inversión a su cuenta manda únicamente ese destino
     (`movementBelongsToInvestmentAsset`, `src/lib/finance-core.ts`): ni la cuenta del instrumento
     —ya no existe— ni la categoría (el orden del ADR 0011 quedó sustituido por el 0012).
   - Para operaciones importadas de Bitvavo, emite únicamente declarado y descripción. Los stores
     mantienen las restricciones de edición y borrado.
   - Los ajustes van por `syncSettingsUpdate` (`src/lib/client/command-mapping.ts`).
2. `src/lib/client/command-mapping.ts`: `syncCreate` / `syncUpdate` / `syncRemove` son las
   primitivas con las que cada intención de `src/lib/client/*-write.ts` encola su comando.
   `syncUpdate`/`syncRemove` direccionan el propio id con la versión que la entidad llevaba
   en el `State` al aceptar la intención (`version` en `src/scripts/types.ts`): nunca la que
   tenga una caché al enviar, que pisaría sin aviso el cambio de otro dispositivo (un
   conflicto con reintento automático, ADR 0003, es el aviso). Sin versión —el `create` sigue
   en la cola— la edición se funde en él y el borrado lo cancela.
3. `src/stores/sync.ts` `enqueueCommand` / `publishMovementCommands` → `src/lib/client/outbox.ts`
   `enqueue` y `src/lib/client/movement-publication.ts`: validan contra los esquemas Effect Schema
   y guardan en IndexedDB. La base `finance-tracker-outbox:<usuario>` es la versión 3: cada subida solo
   añade tiendas (`movementPublications`, `intents`, `intentProgress`) sin tocar `commands`, de
   modo que una cola pendiente de una subida anterior de la misma base sobrevive; una conexión antigua que bloquee
   la subida produce un error tipado y visible en vez de esperar indefinidamente. Los comandos
   siguen siendo byte-compatibles con `/api/sync`: la intención viaja solo en la entrada de la cola.
   `flush` envía a `POST /api/sync`.
4. `src/lib/server/sync/command-schemas.ts`: esquema (Effect Schema) del comando. Lo comparten cliente y
   servidor. Los objetos son `.strict()`: un campo que falte aquí hace que la cola rechace el
   comando al encolarlo. Aquí viven también el tipo de cada entidad (`SYNC_ENTITY_TYPES`), su
   colección (`SYNC_COLLECTIONS`) y el esquema que decodifica cada fila del servidor a su forma
   del modelo de lectura (`entityRowValidators`, #620): la mitad compartida del registro.
5. `src/lib/server/sync/entity-registry.ts`: la entrada de cada entidad ata su esquema del Comando
   a su tabla Drizzle (`src/db/schema/*.ts`), su repositorio (`src/db/repositories/<entidad>.ts`:
   `undefined` deja el valor, `null` lo borra) y su colección. El mapa `fields` nombra la columna
   de cada campo del Comando —o el hijo anidado (`operation`, `allocations`, `balances`)— y está
   tipado contra ambos lados: quitar un campo del Comando o una columna de la tabla sin tocar la
   entrada es un error de compilación. Las entidades con lógica propia declaran ganchos opcionales
   de carga, alta o edición en su entrada; las demás usan el CRUD por defecto del repositorio.
   `applyOneCommand` (`apply-command.ts`) despacha por el registro, sin `switch` por entidad.
   Las migraciones siguen en `migrations/`, escritas a mano con el siguiente número libre tras la
   base (`0000_base.sql` contiene el esquema completo, incluido el trigger de admisión de auth y
   su fila semilla de `auth_policy`; las siguientes se añaden a mano, no se regenera la base), y
   Drizzle declara los mismos `CHECK` que ella (lo vigila un test de paridad).

## Vuelta: de D1 al estado de la UI

8. La lectura privada (`src/lib/server/private-read.ts`) recorre el registro —lista cada entidad,
   aplica su `yearFilter` si lo tiene y adjunta sus relaciones con su gancho `attach`— y
   `buildBootstrapPayload` (`src/lib/server/bootstrap-payload.ts`, `GET /api/bootstrap`) sirve
   esas colecciones con su revisión y el catálogo de instrumentos.
9. El modelo de lectura (`src/lib/client/sync-read-model.ts`) decodifica cada fila al entrar —
   bootstrap, cambios remotos y caché por el mismo esquema por entidad de la mitad compartida
   del registro (`entityRowValidators` en `command-schemas.ts`), que va de la fila del servidor a
   la forma del `State` con un nombre por campo; un dato que no decodifica se rechaza ahí, nunca
   se proyecta como cero. La caché de IndexedDB lleva la versión de esa forma
   (`READ_MODEL_SHAPE_VERSION`): si no coincide se descarta el modelo guardado —nunca la cola de
   comandos, que vive en otra base— y el arranque hace un sync completo. Sobre ese modelo,
   `applyPendingCommands` superpone los comandos en cola (traduciendo sus campos a los nombres
   decodificados y aplanando la operación del comando con el módulo de la Operación) y `applyRemoteChanges`
   pliega los cambios confirmados, avanzando la revisión solo si todos se pudieron representar.
10. `projectSyncState` (`src/lib/client/state-projection.ts`) solo deriva lo que ninguna fila
    trae sola: el mes de accounting, el destino por tipo, la fecha de la próxima cuota, el flujo
    de un aporte, los saldos por cuenta y la clave de una ocurrencia; el resto ya viene
    decodificado del paso anterior. Moneda propia, hora y declarado se conservan para cualquier
    movimiento; solo los campos de operación se limpian cuando deja de ser inversión. No se
    inventan compra/venta, títulos ni precio cuando faltan.

**Fuera de la cadena**: la copia JSON de Datos. Exportación e importación recorren las colecciones
del registro: la exportación aplica el gancho `projectExportRow` de la entrada cuando la copia
difiere de la fila (la `operation` del movimiento), y la importación recrea cada colección con el
constructor de filas de su entidad en `src/pages/api/data/import.ts`, donde un campo nuevo de la
copia sí se añade a mano. `tests/integration/d1/api/data-export-import.test.ts` (`seedFullDataset`)
comprueba que exportar → importar → exportar no pierde nada: rellena el campo nuevo en la semilla.

La vinculación de movimientos a una cotización fija sus ids objetivo al pulsar Vincular
(`src/lib/client/instrument-link.ts`) y se acepta solo después de persistir la intención y esos ids
en la base de la cola. Arranque y reconexión reconstruyen cada objetivo desde el estado **actual**
del movimiento (nunca desde una instantánea guardada) y publican comando y progreso en la misma
transacción; un paso ya encolado por otra pestaña se omite en vez de duplicarse. Tras un conflicto
el módulo relee el movimiento y genera otro intento con identidad nueva; el resto de comandos
conserva el rebase automático de ADR 0003. El registro de objetivos pendientes que reconoce un
desvínculo explícito es de la página y está aislado por usuario: se reinicia al cambiar de sesión y
olvida sus ids cuando la intención termina, para que un usuario no marque publicaciones de otro.

La caché sigue siendo una proyección reconstruible en otra base: las confirmaciones se incorporan
antes de retirar el comando, y la retirada del comando y el avance del paso de la intención se
confirman juntos en la base de la cola. Si la respuesta se pierde o el proceso se interrumpe entre
esos pasos, el mismo comando (mismo `commandId` y contenido) queda disponible para un reenvío
idempotente; un cambio de contenido o un reintento explícito tras un rechazo definitivo usan un
`commandId` nuevo conservando la identidad del movimiento. Los estados visibles distinguen guardado
local, espera de conexión o dependencia, pendiente, confirmado, fallo definitivo y resultado
parcial; el fallo permite reintentar o descartar, y el descarte solo cancela lo que aún no se ha
reclamado, reconciliando antes un envío incierto. Los registros `intents`/`intentProgress` guardan
la dependencia de configuración (#491) y las confirmaciones recurrentes (#492).

La confirmación de un pendiente (`src/lib/client/recurring-write.ts`) persiste una reserva única
por pendiente con la edición resuelta, un solo id de movimiento y sus marcas; el alta del
movimiento se publica en la misma transacción que acepta la intención. La actualización del
pendiente solo se construye después de que el servidor confirme ese movimiento, para que nunca
referencie un movimiento que no pudo existir. Recargar, repetir desde otra pestaña o reintentar
reutiliza la reserva y la identidad; un rechazo definitivo espera un reintento explícito, que
emite un `commandId` nuevo conservando el movimiento. Descartar no revierte un movimiento ya
confirmado: el pendiente se conserva confirmado y enlazado a ese movimiento en la proyección (no se
reabre, para no habilitar una segunda confirmación), la reserva permanece para impedir otra
identidad y el resultado parcial se muestra; una reserva ya enlazada y confirmada se olvida para no
crecer sin límite.

El guardado de una regla (`src/lib/client/recurring-rule-write.ts`) usa el mismo protocolo con pasos
nombrados: publica el comando de la regla, después un paso por cada ocurrencia generada y solo al
final el avance del calendario; una recarga retoma el paso pendiente con los ids ya aceptados y sin
esperar confirmación remota. La regla se direcciona por su id propio. Las escrituras de una misma regla se publican en orden de aceptación y ninguna edición
se publica mientras otra anterior siga sin resolver, para que un comando antiguo reenviado no pise
la edición aceptada (ADR 0003 solo rebasa contra la versión, no contra una edición posterior).
Eliminar una regla publica únicamente su `remove` —el servidor borra sus pendientes en cascada— y
descarta antes las intenciones pendientes de esa regla, para no encolar actualizaciones condenadas a
`not_found`. Un `not_found` de actualización de un pendiente cuya regla ya no existe en el servidor
se trata como dependencia resuelta: no produce el aviso global, aunque la intención conserve su
estado parcial. La unicidad de una ocurrencia por regla+fecha se comprueba **dentro** de la misma
transacción que publica el comando, no con una lectura previa, de modo que dos pestañas no pueden
encolar dos pendientes para el mismo vencimiento. Las acciones de reintentar/descartar de la barra
lateral enrutan las intenciones recurrentes al módulo recurrente; el descarte parcial conserva el
pendiente confirmado, su enlace y el reintento visible.

## Patrón por entidad

El `State` guarda cada entidad tal como la define el servidor, con su id, en una sola colección;
las demás la referencian por ese id. «Por tipo», «por año», «del año activo» o el nombre visible
son lecturas derivadas (`src/lib/{categories,accounts,budget-cells,wealth-snapshots,goals,recurring}.ts`),
nunca listas paralelas guardadas. La celda de presupuesto no tiene id propio en el dominio: su
clave es categoría, año y mes (su fila sí lleva id y versión en el `State`, para direccionarla).
Escribir es una intención por verbo en `src/lib/client/*-write.ts` (y
`movement-commands.ts` para movimientos): el id se fija al aceptar en el store y el comando se
reconstruye desde el estado vivo al publicar. Una referencia es un id (#624): quien referencia
una entidad recién creada espera solo a que su `create` aterrice en la cola de esta pestaña
(`awaitQueuedCreate`), nunca a resolverla en una caché ni a su confirmación. La versión de una
edición o borrado es la que la entidad llevaba en el `State` al aceptar la acción. Si falta el
id requerido, la intención devuelve `false` y el store muestra el fallo; si el id no existe en
el servidor, el rechazo salta por la vía actual de la sincronización. Reordenar
categorías es una intención que publica un `update` de `sortOrder` por categoría que cambia: el
servidor no tiene comando de orden en bloque.

**La Operación va aplanada en el cliente.** En el `State`, un movimiento de inversión lleva
`side`, `units`, `unitPrice`, `fee` e `instrumentId` como campos propios (el `symbol` es una
lectura derivada del instrumento para mostrarlo, nunca un dato guardado). Un solo módulo
(`src/lib/operation.ts`, #623) aplana y anida: la decodificación de la fila aplana el
`tradeDetail` del bootstrap al entrar al modelo de lectura, y `buildMovementData` vuelve a
anidar al publicar; la copia JSON anida igual al exportar, y el generador del demo y los
payloads de Bitvavo nacen anidados de ahí. En todo lo que está por encima del repositorio la
Operación habla `units`/`unitPrice` en números; las columnas `quantity` (texto) y
`price_minor` no cambian y su traducción vive solo en el repositorio de movimientos. La ADR
0002 manda sobre el comando, no sobre la memoria, y los campos opcionales representan una
operación incompleta que la escritura conserva omitiendo `operation`. Su lado puede ser
`buy`, `sell` o `opening` (el movimiento de apertura: títulos ya tenidos, coste en el precio
e importe cero).

**Un objetivo de patrimonio sin fila no existe.** El catálogo de slots (títulos, orden y grupo)
vive en `SLOTS` (`src/domain/goals/view-model.ts`); un slot sin fila del servidor se lee como no
definido y no cuenta en los ritmos ni en el Dashboard. No se inventan importes.

Todo lo que va del store hacia abajo devuelve `Effect` (#625): las intenciones (`*-write.ts`,
`movement-commands.ts`, `recurring-write.ts`, `recurring-rule-write.ts`, `instrument-link.ts`), los
comandos del Movimiento, la Cola de comandos (`outbox.ts`, `durable-intents.ts`,
`movement-publication.ts`), el modelo de lectura (`sync-read-model.ts`, síncrono salvo la caché de
`idb-cache.ts`) y la Proyección (`state-projection.ts`, pura). Las funciones puras quedan puras y
síncronas —no se envuelven en `Effect` (ADR 0006)—: la Proyección, la decodificación del modelo de
lectura y el módulo de la Operación (`src/lib/operation.ts`) son el ejemplo; solo lo que toca
efectos (E/S, fallo, concurrencia) devuelve `Effect`, y solo las acciones de los stores lo ejecutan. El store de sincronización expone las
primitivas `Effect` de su borde (`enqueueCommandEffect`, `publishMovementCommandsEffect`, las de
intenciones durables, `getSettingsVersionEffect`, las de las altas en cola) y el único runner que
ejecuta Effects como `Promise` —apoyado en `runtime.ts`, el único sitio del cliente que los ejecuta—:
`runEffect`/`runIntention`. Solo las acciones de los stores lo usan (#625; los puentes HTTP previos al
runtime, `runClientHttp`, quedan fuera de este camino); los componentes de `src/neon/` nunca ejecutan
Effects y siguen llamando a las acciones del store como siempre. Un fallo de una intención llega
tipado al store (`InvalidCommandError`, `ClientStorageError`) y el store decide cómo mostrarlo
(`lastError`/toast). Dentro de una transacción de IndexedDB, los callbacks siguen siendo `Promise`
acotados a ella —la transacción caduca si se suspende fuera de esa forma—; la frontera de cada módulo
sigue siendo `Effect`. La presentación (toasts) queda en el store o en el shell, nunca en las
intenciones.

El Instrumento es símbolo + mercado (#622, ADR 0012): el catálogo compartido
(`market_instruments`) es único por (símbolo visible, mercado) —las criptos usan el mercado
«cripto»— y guarda una sola vez el tipo, la divisa y la fuente de precio (proveedor y ticker,
opcionales: sin fuente, el instrumento se valora al precio de su última operación). La ficha
(`user_instruments`) es solo el enlace (persona, catálogo): sin copia de la cotización, sin
cuenta fija y sin títulos iniciales/manuales —la posición sale de los movimientos, la apertura
incluida—. Crear la ficha con un símbolo nuevo encuentra o crea la fila del catálogo por esa
identidad (honrando el id que acuñó el cliente); editar la ficha corrige la fuente en el
catálogo para todos. La tabla `market_quotes` se eliminó: nadie la llenaba. Bitvavo casa por
(símbolo, «cripto») y Stock Events por el símbolo visible de sus instrumentos. Las plantillas
recurrentes y pendientes conservan su símbolo tecleado —son plantillas—: al confirmar, su
movimiento resuelve o crea el instrumento por identidad antes de publicar (#622/#623).

## Tocar el tipo de movimiento

Añadir o cambiar un tipo (`income`, `expense`, `investment`, `saving`…) afecta además a sitios que
el compilador no siempre marca. Tras `bun run check`, busca el tipo con `grep -rn` en:

- `src/lib/finance-core.ts` y `src/neon/dashboard/view-model.ts`: totales y patrimonio.
- `src/domain/transactions/registry.ts`, `src/neon/entry/` (tipos de la hoja de alta,
  `entry-types.ts`) y `src/neon/sections/transactions/`: etiquetas y formulario.
- `src/stores/recurring.ts` y `src/domain/recurring/pending.ts`: reglas y pendientes.
- `src/data/demo-seed.ts` (y regenerar `src/data/demo-bootstrap.json` con `bunx tsx scripts/generate-demo-bootstrap.ts`) y `src/lib/client/webmcp.ts`.
- `tests/unit/finance-core.test.ts` y `tests/unit/neon-dashboard-view-model.test.ts`.

## Test

El contrato por entidad vive en `tests/integration/d1/round-trip/entity-contract.test.ts`:
el ejemplo fijo de cada entrada del registro (`example` en
`src/lib/server/sync/entity-registry.ts`) viaja Comando → aplicar → bootstrap →
decodificación → `State`, y cada campo llega igual, en el alta y en la edición
(`example.update`, tipado contra el payload de `update`). Un campo nuevo se añade al
ejemplo de su entidad con un valor distintivo en ambas mitades; los tests de comportamiento de
`tests/integration/d1/round-trip/` se quedan como están.

## Ajustes en `settingsUpdate`

La distribución del inicio de escritorio viaja como un único ajuste JSON versionado,
`dashboardLayout`. El comando `settingsUpdate` reemplaza el documento entero. En el demo el mismo
comando aterriza en su cola local (nunca se envía) y el modelo de lectura lo proyecta tras
recargar, igual que el tema: ningún ajuste de UI vive solo en memoria. `null` delega en
la distribución por defecto, mientras que `{ version: 1, items: [] }` conserva un inicio vacío.
Cada elemento lleva su casilla (`id`, `col`, `row`, `w`, `h`) y, en los widgets con gráfica,
un `chart: 'end'` opcional cuando la gráfica va después de las cifras; sin él va antes.
La cola pendiente proyecta el mismo valor antes de que lo confirme el servidor. El estado y la
copia JSON conservan el documento, y el diseño interpreta los widgets y sus tamaños mínimos.

La agrupación de la portada de Inversión (`account`, `instrument` o `type`) viaja como el ajuste
`investmentGrouping` (`user_settings.investment_grouping`, `NULL` es `account`). Es un texto con
esos tres valores, no un documento: el comando `settingsUpdate` lo reemplaza, la cola pendiente
lo proyecta y la copia JSON lo conserva (un valor desconocido se guarda como `NULL`). Lo escribe
`neon/sections/investment/grouping-store.ts`.
