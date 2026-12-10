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
   - Resuelve la cuenta; la categoría viaja por su propio id (#607), esperando si hace falta a que
     su `create` —recién encolado en esta sesión— aterrice antes en la cola. Omite el comando
     si la cuenta requerida no se puede resolver.
   - Resuelve los instrumentos del bootstrap en caché por su id propio; incluye la referencia
     cuando está disponible sin exigir un instrumento de catálogo.
   - Prioriza la moneda propia, sin convertir importes, y envía hora y declarado para cualquier tipo.
   - Incluye la operación anidada solo con compra/venta explícita y títulos/precio finitos presentes.
     Una operación insuficiente se omite para conservar la previa en D1 o en un alta aún en cola. Cambiar a un tipo distinto
     de inversión envía `null`, eliminando solo la operación.
   - Envía `accountingMonth` (1-12) solo cuando el mes elegido difiere del de la fecha; si no,
     `null` y el mes sigue a la fecha. Es ya el mismo número que `Transaction.month` (ADR 0008):
     la proyección (`projectSyncState`) lo copia tal cual y, si es `null`, lo deriva de `date`.
   - Envía `destinationAccountId` en un ahorro (cuenta de efectivo, obligatoria) y en una inversión
     (cuenta de inversión donde queda el instrumento, opcional; ADR 0011). Si el destino consta pero
     no se puede resolver, el comando se omite hasta que resuelva. En los demás tipos va `null`, que
     borra el destino al cambiar de tipo; pasar de ahorro a inversión o al revés tampoco lo
     arrastra. El servidor exige que sea de efectivo en un ahorro y de inversión en una inversión.
     La proyección lo devuelve a `Transaction.destinationAccountId` solo en esos dos tipos. Al
     atribuir una inversión a su cuenta, manda el destino explícito, luego la cuenta de su
     instrumento y por último la categoría (`movementBelongsToInvestmentAsset`,
     `src/lib/finance-core.ts`).
   - Para operaciones importadas de Bitvavo, emite únicamente declarado y descripción. Los stores
     mantienen las restricciones de edición y borrado.
   - Los ajustes van por `syncSettingsUpdate` (`src/lib/client/command-mapping.ts`).
2. `src/lib/client/command-mapping.ts`: `syncCreate` / `syncUpdate` / `syncRemove` convierten la
   intención de cada entidad en comando. Las intenciones por verbo viven en los módulos
   `*-write.ts` de `src/lib/client/` (#607–#613) y se construyen desde el estado vivo por el id
   propio; ya no se comparan listas antes/después (el antiguo `syncListDiff` se borró en #612 al
   quedarse sin llamadores).

   **`syncCreate`/`syncUpdate`/`getEntityRef` son primitivas internas de las intenciones**, no
   una vía de escritura paralela: la decisión de la épica prohíbe escribir _por diff_ (deducir
   comandos comparando listas antes/después, o resolver entidades por nombre), no usar la
   primitiva de comando dentro de una intención por verbo que ya fijó el id al aceptar y
   reconstruye su payload desde el estado vivo. `getEntityRef` (en `src/stores/sync.ts`) es la
   resolución de la referencia ya fijada —su versión para el `update`/`remove` y para esperar
   al `create` aún en cola (`settled*Id`)—, nunca una correlación que inventar al publicar.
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
   comando al encolarlo.
5. `src/lib/server/sync/apply-command.ts`: `applyOneCommand`, un `case` por entidad.
6. `src/db/repositories/<entidad>.ts`: escritura. `undefined` deja el valor, `null` lo borra.
7. `src/db/schema/*.ts` (Drizzle) + migración en `migrations/`, escrita a mano con el
   siguiente número libre tras la base (`0000_base.sql` contiene el esquema completo,
   incluido el trigger de admisión de auth y su fila semilla de `auth_policy`; las
   siguientes se añaden a mano, no se regenera la base).

## Vuelta: de D1 al estado de la UI

8. `src/lib/server/bootstrap-payload.ts` `buildBootstrapPayload` (`GET /api/bootstrap`).
9. `src/lib/client/sync-read-model.ts` `applyPendingCommands` (el mismo módulo que aplica los
   cambios del servidor con `applyRemoteChanges`): aplica sobre el bootstrap los comandos aún
   en cola. Los ajustes booleanos se declaran aquí. Reconstruye la operación de los comandos de
   movimientos como `tradeDetail` para que también se vea tras reiniciar sin conexión; omitirla
   conserva la previa. Los datos de red se validan una sola vez con Effect Schema al entrar en
   este módulo (`parseSyncBootstrap` para el bootstrap; cada cambio y su payload en
   `applyRemoteChanges`).
10. `src/lib/client/state-projection.ts` `projectSyncState`: filas relacionales → estado, ya
    completo en una sola pasada, y `src/scripts/types.ts` (tipo `State`) es su forma. La
    proyección decodifica las filas tal cual las guarda el servidor, con los comandos aún en
    cola ya aplicados por el modelo de lectura (#605): no hay un paso posterior que complete ni
    traduzca el estado. Moneda propia, hora y declarado se conservan para cualquier movimiento;
    solo los campos de operación se limpian cuando deja de ser inversión. No se inventan compra/venta,
    títulos ni precio cuando faltan.

**Fuera de la cadena**: la copia JSON de Datos. `src/pages/api/data/export.ts` vuelca las filas
y `src/pages/api/data/import.ts` las recrea campo a campo, así que un campo nuevo también se
añade ahí. `tests/integration/d1/api/data-export-import.test.ts` (`seedFullDataset`) comprueba
que exportar → importar → exportar no pierde nada: rellena el campo nuevo en la semilla.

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

El patrón por entidad que fijan las categorías (#607) y siguen las hijas siguientes (#608–#613):
el `State` guarda la entidad tal como la define el servidor, con su id propio, y las demás
entidades la referencian por ese id (`categoryId`); «por tipo», «por año» o el nombre visible son
lecturas derivadas de esa única colección (`src/lib/categories.ts` para categorías), nunca listas
paralelas guardadas. La escritura es una intención de dominio por verbo (`createCategory`,
`renameCategory`, `removeCategory`, `reorderCategories`, `setCategoryEmoji` en
`src/lib/client/category-write.ts`): el id se fija al aceptar en el store, el comando se reconstruye
desde el estado vivo (un renombre es un solo `update` de la misma fila, no un borrado y un alta) y
ninguna escritura resuelve la entidad por nombre. El reorden es una sola intención de cliente
(`publishCategoryOrder`, una llamada): el servidor no tiene comando de orden en bloque, así que
publica un `update` de `sortOrder` por cada categoría que cambia, encolados en orden por la vía
ordinaria de la cola. No es una transacción única de IndexedDB —el único seam atómico
multi-comando (`publishIntentCommands`) exige una intención durable con pasos que reanudar, y
montar esa maquinaria para un reorden sería desproporcionado—; la intención es la unidad, no el
lote. Quien referencie una entidad recién creada espera a que su
`create` aterrice en la cola (`settledCategoryId`) para no adelantarlo. La vuelta borra su tramo de
proyección en la misma hija, y los tests de ida y vuelta comprueban ids. La proyección de
categorías conserva el `id` del servidor.

Las celdas de presupuesto siguen el mismo patrón (#609): una sola colección en el `State`
(`budgetCells`) con la clave natural del servidor — `categoryId`, año y mes (1-12) — y el plan de
un año por categoría es una lectura derivada (`src/lib/budget-cells.ts`: `plannedAmount`,
`plannedYear`), nunca un array de 12 meses guardado. Fijar un importe es una intención con el año
explícito (`publishBudgetCellSet` en `src/lib/client/budget-write.ts`, tras esperar al `create`
de la categoría con `settledCategoryId`): ya no depende del año activo al encolar, y guardar un
plan sincroniza solo los meses que cambian. La proyección deja de repartir las celdas entre el
plan activo y un histórico por año, y la proyección no rellena filas a cero para las
categorías sin presupuesto: celda ausente es cero en la lectura.

Las cuentas siguen el mismo patrón (#608): una sola colección en el `State` con el `id` y el
`kind` del servidor (`cash`, `investment`, `liability`), y las listas de efectivo, inversión y
pasivo son lecturas derivadas (`src/lib/accounts.ts`). La escritura es por intención en
`src/lib/client/account-write.ts` (alta, edición, archivado, cambio de tipo y borrado;
`stores/settings.ts` ya no usa `syncListDiff` para cuentas): cambiar el tipo es un solo
`update` del `kind` de la misma fila, así que la cuenta sale de la lectura de un tipo y entra en
la del otro sin moverse de colección. Quien referencie una cuenta —movimientos, snapshots,
instrumentos, reglas— la resuelve con `settledAccountId`, que espera a su `create` en cola y
devuelve `null` si aún no consta, para que las intenciones durables sigan pendientes hasta que la
referencia aparezca. Todas las referencias (`accountId`, destinos, liquidez TWR, instrumentos,
asignaciones) llevan el id del servidor, sin traducción. El reparto de los saldos de un snapshot por tipo se eliminó en su propia hija (#610): se
lee del `kind` de la cuenta en cada lectura, no de la lista en la que estaba.

Los snapshots de patrimonio siguen el mismo patrón (#610): una sola colección en el `State`
(`wealthSnapshots`) con el `id`, el año y el mes del servidor y un saldo por cuenta, y «los del año
activo» y «los saldos de este tipo de cuenta» son lecturas derivadas
(`src/lib/wealth-snapshots.ts`: `snapshotsByMonth`, `snapshotBalancesOfKind`). Guardar un snapshot
es una intención por su id (`publishWealthSnapshotSave` en `src/lib/client/wealth-snapshot.ts`),
con el año explícito en el snapshot: guardar el de otro año no cambia el año activo, y cambiar el
año activo no intercambia nada en `financial-state`. La proyección deja de recortar los snapshots
del año activo en un mapa por mes y de repartir sus saldos entre `accounts`/`investments`/
`liabilities` según el tipo de cuenta del bootstrap.

Los movimientos siguen el mismo patrón (#611): una sola colección en el `State`
(`transactions`) con el `id` del servidor —el que el cliente acuñó al crear—, y las lecturas
por año, mes contable o cuenta son derivadas (`domain/transactions/registry.ts` y los
view-models de Movimientos e Inversión). Escribir es una intención por verbo en
`src/lib/client/movement-commands.ts` (alta, edición, borrado, restauración, edición y borrado
en lote, y los cargos materializados de suscripciones, cuyos ids devuelve
`materializeDueSubscriptions`): el id se fija al aceptar en el store y el comando se reconstruye
desde el estado vivo en el momento de publicar, sin comparar listas antes y después. La
publicación conserva la disciplina de generaciones y huellas de `movement-publication.ts` para
las continuaciones durables (vínculo de instrumento y confirmación de pendientes comparten
conversión y publicación). La proyección devuelve el `id` de la fila.

**Decisión (#611): la Operación sigue aplanada en el cliente.** En el `State`, un movimiento de
inversión lleva `side`, `units`, `unitPrice`, `fee`, `symbol` e `instrumentId` como campos
propios, y la proyección los reconstruye desde el `tradeDetail` del servidor. La ADR 0002 manda
sobre el _comando_ —la operación viaja anidada dentro del comando del movimiento, nunca como
entidad aparte—, no sobre la representación en memoria: anidar también en el cliente obligaría
a reescribir todos los lectores del dominio (posiciones, valoración, formularios y las
plantillas de reglas y pendientes, que son de #613) sin cambiar ningún comportamiento, y
perdería el estado «operación incompleta» que los campos opcionales representan y que la
escritura debe preservar omitiendo la operación en vez de borrarla. Al escribir, el comando
vuelve a anidar (`operation` en `buildMovementData`, `null` solo al salir de inversión).

Las suscripciones siguen el mismo patrón (#612): una sola colección en el `State`
(`subscriptions`) con el `id` del servidor, y las activas, las pausadas y los próximos cobros
son lecturas derivadas del análisis de suscripciones. Escribir es una intención por verbo en
`src/lib/client/subscription-write.ts` (alta, edición con su ancla de fechas, pausa o
reactivación y borrado): el id se acuña al aceptar con `newId()` y el comando se reconstruye
desde el estado vivo, resolviendo cuenta y categoría con `settledAccountId` /
`settledCategoryId`. El refresco del arranque publica la edición de las suscripciones
recuperadas (sin fecha guardada) y de las que avanzaron al materializar cobros, por esos ids.
Si una referencia requerida no resuelve, la intención devuelve `false` y el store sustituye el
aviso de éxito por el fallo («No se pudo guardar la suscripción»): ningún guardado de estas
entidades pasa en silencio. La proyección devuelve el `id` de la fila.

Los objetivos siguen el mismo patrón (#612): una sola colección en el `State` (`goals`) con el
`id` y la `key` del servidor, y «los objetivos de ahorro» —con `categoryId`, la categoría de
ahorro que suman— y «el objetivo de patrimonio de un slot» —sin categoría, bajo su clave
(`short` … `investmentCrypto`)— son lecturas derivadas (`src/lib/goals.ts`: `savingGoals`,
`wealthGoalOf`). Escribir un objetivo de ahorro es una intención por verbo en
`src/lib/client/saving-goal-write.ts` (alta, edición, plan mensual y borrado), con el mismo
aviso visible si el comando no se puede encolar.

**Decisión (#612): los slots ya no se inventan.** `DEFAULT_GOALS` y sus nombres e importes
predefinidos han desaparecido. La clave de slot es ahora solo el `key` que el servidor guarda
en la fila (con índice único por usuario y clave), y el catálogo de dominio —títulos, orden,
grupo y qué slots son partes de la cartera— vive en `src/domain/goals/view-model.ts`
(`SLOTS`). Un slot sin fila se lee como no definido (importe 0): no cuenta en los ritmos ni en
el bloque de objetivos del Dashboard, y ningún importe del JSON antiguo sobrevive en el cliente.
Es un **cambio visible deliberado**, no un descuido: antes, un slot sin fila mostraba en el
Dashboard los importes que `DEFAULT_GOALS` inventaba; ahora no muestra ninguno hasta que el
usuario lo define. Se mantiene por decisión expresa —no inventar datos—, aunque la portada se
vea más vacía en las cuentas nuevas.
La clave de un objetivo de ahorro sigue siendo `saving:<id>`, ahora derivada del id que el
propio objetivo acuña al crearse.

Los aportes siguen el mismo patrón (#612): una sola colección en el `State` (`contributions`)
con el `id` del servidor y el reparto de su flujo por cuenta. No tienen escritura desde la UI:
llegan del servidor (importación de datos) y la lectura `getContributionEntriesFromSnapshots`
los cruza con los snapshots de patrimonio para el TWR.

**Decisión (#612): el origen del flujo es una lectura derivada.** `flowSource` es un
concepto del dominio derivado al leer, nunca guardado en el servidor: `allocations` cuando el
flujo es la suma del reparto por cuentas, y `direct` cuando el flujo va guardado directamente
en la aportación. Es el mismo cálculo de siempre (`deriveContributionFlow` en
`src/scripts/contribution-workflow.ts`); solo cambia la etiqueta, y ya no se conserva ninguna
leída de datos antiguos.

Las reglas recurrentes, los pendientes y los vínculos de instrumento siguen el mismo patrón
(#613): una sola colección en el `State` por entidad (`recurringRules`, `pendingMovements`) con
el `id` del servidor, y los pendientes de una regla, los pendientes abiertos y las reglas que
generan pendientes —todas menos las de inversión, que viven en Inversión— son lecturas derivadas
(`src/lib/recurring.ts`), nunca listas paralelas guardadas. La clave de ocurrencia se construye
desde el id del servidor de la regla (`<ruleId>:<fecha>`), la misma que el generador del dominio
construye desde la regla que tiene en el `State`. Las intenciones durables de confirmación y de
regla ya fijaban sus ids al aceptarse; ahora fijan ids del servidor, y ninguna resolución de
cuenta, categoría, regla, pendiente o movimiento necesita correlación alguna: la
confirmación reconstruye su comando desde el estado vivo tras el acuse del movimiento, resolviendo
la regla y el movimiento por su id propio. Un instrumento de catálogo sin configuración privada se
direcciona por el id del servidor de su fila —como hacen las cotizaciones y la referencia del
movimiento—. Los fallbacks genéricos de resolución del store de sync (`getEntityRef`,
`getInstrumentId`, `getUserInstrumentId`) buscan solo por ese id, el emparejamiento de la cola en
el modelo de lectura igual, y el símbolo de un mapeo de Stock Events sale de su columna
`stockevents_symbol`, completada por la migración que retiró la columna de correlación (#614).

Los módulos `recurring-write.ts`, `recurring-rule-write.ts` e `instrument-link.ts` son el borde de
acciones de Pinia que ejecuta las promesas (ADR 0006); los primitivos `Effect` —transacciones,
reservas y publicación atómica— permanecen en `durable-intents.ts`, `movement-publication.ts` y
`outbox.ts`, y la presentación (toasts) queda en el store o en el shell, nunca en estos módulos.

Las cotizaciones se configuran por símbolo con `userInstrument.quoteConfig`: símbolo visible,
ticker de consulta opcional (`quoteSymbol`), proveedor,
mercado, moneda y títulos manuales son privados del usuario. `alias` referencia su cuenta de
agrupación. El alta materializa la referencia del catálogo global sin modificar definiciones de
otros usuarios; los cambios del proveedor y ticker actualizan solo la configuración privada.
La proyección toma esa configuración de `userInstruments`, incluidos los comandos pendientes,
y conserva los precios transitorios solo si no cambia su fuente.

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

`tests/integration/d1/round-trip/` ejecuta los stores reales contra SQLite con
`migrations/` aplicadas y cubre la ida y la vuelta completas. Un campo nuevo lleva su caso en el
fichero de su entidad.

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
