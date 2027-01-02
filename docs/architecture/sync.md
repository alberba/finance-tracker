# Sincronización

El camino de un campo se lee en el código: la entrada de cada entidad en
`src/lib/server/sync/entity-registry.ts` (con su mitad compartida en `command-schemas.ts`) ata
Comando, tabla, repositorio, colección y decodificador de la copia JSON, y
`tests/integration/server/round-trip/entity-contract.test.ts` comprueba cada campo con el ejemplo
de la entidad (`entity-contract-examples.ts`, al lado), también al exportar → importar → exportar. Las conexiones, los Registros externos y los Vínculos de
procedencia de integraciones no tienen comando: viven en el registro de solo lectura del mismo
módulo y los escribe solo el servidor (ver [más abajo](#integraciones-externas)). Aquí queda solo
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

Un `create` que ya ha salido hacia el servidor no se modifica ni se retira de la cola: quizá esté
aplicado. Cambiar o eliminar la fila recién creada viaja detrás como comando propio, sobre la versión 1
(`CREATED_VERSION`). Solo se pliega en el `create` mientras no se ha intentado enviar.
`mayHaveLeft` (`outbox.ts`) es la única respuesta a «¿pudo salir?»: mira `sentAt`, que se escribe en
la entrada dentro de la transacción que la reclama. Esa transacción devuelve las entradas tal como
quedaron, y eso es lo que se envía. La marca no se retira si el envío falla, aunque no llegara a la red.

Qué hacer con cada respuesta del servidor (retirar el comando, repetirlo sobre otra versión, dejarlo en la
cola o avisar de que se pierde) lo decide `decideSyncResult` (`src/lib/client/sync-decision.ts`), sin
efectos; `sendBatch`, en el store, los aplica.

**La Operación va aplanada en el cliente.** En el `State`, un movimiento de inversión lleva
`side`, `units`, `unitPrice`, `fee` e `instrumentId` como campos propios (el `symbol` es una
lectura derivada del instrumento para mostrarlo, nunca un dato guardado). Solo
`src/domain/transactions/operation.ts` (#623) aplana y anida. Por encima del repositorio la Operación habla
`units`/`unitPrice` en números; las columnas `quantity` (texto) y `unit_price` (texto decimal
normalizado, hasta 12 decimales, #505) no cambian y su traducción vive solo en el repositorio de
movimientos. La ADR 0002 manda sobre el comando, no
sobre la memoria, y los campos opcionales representan una operación incompleta que la escritura
conserva omitiendo `operation`. Si se hizo en otra divisa lleva `exchange` (moneda, cambio e importe
que se enseña; [ADR 0014](../adr/0014-el-importe-va-en-la-moneda-base-y-la-operacion-guarda-su-cambio.md)):
`amount` va siempre en la moneda base. Un comando con `operation` lleva siempre `exchange`, con `null`
si no hay cambio; si falta y el guardado lo tiene, el servidor rechaza el comando. Su lado puede ser `buy`, `sell` u `opening` (el movimiento de
apertura: títulos ya tenidos, coste en el precio e importe cero).

Las plantillas de movimiento — reglas recurrentes y ocurrencias pendientes — llevan la
operación aplanada con `instrumentId` (nunca un `symbol` suelto) y, en una inversión, la cuenta
destino obligatoria; al confirmar se construye el movimiento con el mismo instrumento y cuenta.
El catálogo es la única identidad: la migración `0004` resuelve los símbolos antiguos por
coincidencia única y deja los ambiguos con `instrument_id` NULL para reparación, sin inventarlos.
Cada ocurrencia (`pending_movements`) es una entidad con id propio y clave natural única
`(user_id, recurring_rule_id, due_date)` en base de datos; las cumplidas guardan una instantánea
de su regla y plantilla, sobreviven a editar o borrar la regla y un Movimiento tiene como máximo
una ocurrencia (`transaction_id` único con FK) (#656). Confirmarla con otra fecha cambia la del
Movimiento, nunca `due_date`: el servidor ignora el `dueDate` de una confirmación, que mandan las
versiones anteriores. El calendario puro de
`src/domain/recurring/` también se materializa en el servidor
(`src/lib/server/recurring/occurrences.ts`) de forma idempotente y publicando los cambios de sync.

**`confirmOccurrence` confirma un vencimiento y guarda su movimiento en un solo comando**: quedan los
dos o ninguno. Hasta entonces, la cola los pinta a la vez (`overlayConfirmation`). No lleva `baseVersion`: si otro dispositivo editó el vencimiento y sigue abierto, vale lo que
aceptó la persona (ADR 0003). Si ya lo cumplió, responde `noop` con el movimiento que tiene y no crea otro; si lo omitió o
canceló, `rejected`, y si lo borró, `not_found`, sin guardar nada. Si el movimiento ya estaba guardado con ese id,
solo lo enlaza.

Las versiones anteriores lo hacían en dos pasos: el `create` del movimiento y después el `update` del vencimiento. Lo que
dejaran a medias en un dispositivo lo termina `src/lib/client/two-step-confirmation.ts`: si el movimiento no salió, pasa
a un solo comando (`convertUnsent`); si pudo salir, repite el mismo comando y solo manda el enlace (`resumeTwoStep`). Ese
fichero se borra entero cuando ya no pueda quedar ninguna.

**Un cargo de suscripción es su suscripción y su fecha.** El movimiento que genera guarda
`subscriptionId` y `subscriptionChargeDate`, con índice único por usuario. Solo viajan en el
`create`: editar la fecha o el importe del movimiento no cambia qué cargo es. Otro `create` con la
misma clave (otra pestaña, otro dispositivo, un cierre a medias) responde `noop` con la fila ya
guardada; el cliente se queda con ella y redirige a su id lo que el usuario hubiera hecho con la
suya. Por eso editar o borrar un cargo aún en cola no se pliega en su `create`: sale en el envío
siguiente, ya con el id definitivo. `subscription_id` no es clave foránea: al borrar la suscripción sus gastos se conservan con su
clave. Los cargos anteriores a la migración `0014` no la tienen y no se comparan.

**Una celda de presupuesto es su categoría, año y mes; una foto de patrimonio, su año y mes**
(`NATURAL_KEYS`). Si otro dispositivo ya la creó, el servidor aplica el `create` como una edición de
esa fila (`findSameEntity`) y responde `applied` con el id guardado: en la misma celda, o en la misma
cuenta de la foto, gana el último en llegar, y el
cliente avisa de que su cambio se reaplicó. Como en los cargos, el cliente adopta ese id y le redirige lo que tuviera en cola para el suyo, ahora sobre la
versión que dejó su `create`; por eso esos cambios tampoco viajan en el mismo envío que él. Mientras el
`create` espera, su fila se ve en lugar de la que haya llegado con la misma clave. Con
`onlyIfMissing` (copiar el plan del año anterior, preparar enero o revisar diciembre) la fila del otro dispositivo se queda como está y
el servidor responde `noop`.

**Una edición lleva solo lo que ha cambiado.** `changedFields` compara la fila con la que había al
editar, así que los campos que cambió otro dispositivo se conservan. Lo hacen movimientos, cuentas,
objetivos y suscripciones. En un movimiento, tipo, cuentas y operación se validan entre sí y viajan
juntos si cambia alguno; con una operación van también importe y moneda (ADR 0002). Una edición que no
cambia nada no se envía.

Un formulario se rellena al abrirlo y la fila puede cambiar en otro dispositivo antes de guardar.
`keepUntouched` (`src/lib/changed-fields.ts`) deja al guardar solo lo que la persona cambió desde
que lo abrió y toma el resto de la fila de ahora; lo que se valida junto se queda como está escrito.
Si mientras tanto se hizo el cobro de una suscripción, su frecuencia nueva cuenta desde ese cobro (`chargedSince`).

**Los saldos de una foto se mezclan por cuenta.** Guardarla otra vez manda `balanceChanges`: solo las
cuentas editadas, con `balance: null` para quitar una. El `create` que cae en la foto de otro
dispositivo se aplica igual. Un saldo que rellenó la aplicación al cerrar el mes lleva `onlyIfMissing`
y no sustituye a uno guardado. `balances` en un `update` es la lista entera y sustituye a la que haya:
solo la mandan las colas de versiones anteriores.
Con cada saldo viaja `parts`, lo que tenía la cuenta al cerrar (`CloseParts`, ADR 0013): gana, se quita o se queda con él. Un
comando sin `parts`, de una versión anterior, conserva las guardadas si el saldo es el mismo (`keepParts`).

**Un objetivo de patrimonio sin fila no existe.** El catálogo de slots (títulos, orden y grupo)
vive en `SLOTS` (`src/domain/goals/view-model.ts`); un slot sin fila del servidor se lee como no
definido y no cuenta en los ritmos ni en el Dashboard. No se inventan importes.

**«Empezar de cero» se publica como un `reset` de tipo `remove`; una restauración, de tipo
`update`.** Al recibirlos, el cliente solo atiende al último: tras una restauración conserva la
cola, y tras un vaciado descarta lo guardado antes de su `createdAt`. Una intención y sus comandos
se fechan por la intención, y la diferencia entre su reloj y `serverTime` cuenta a favor de conservar.
Si el reloj se corrige entre apuntar un cambio y recibir el vaciado, esa diferencia ya no se ve y el
cambio puede quedar en el lado equivocado.
Si la respuesta del vaciado se pierde, el cliente no lo reenvía: busca ese `reset` después de la revisión de la copia
descargada. Si no lo encuentra, dice que no lo sabe; repetirlo a mano es seguro, porque el servidor reconoce esa revisión.

**Restaurar conserva el id de las filas que el usuario tiene en ese momento** (`restoreBackup`), para
que la cola de otro dispositivo encuentre sus cuentas y movimientos. El resto recibe uno nuevo: una fila
ya borrada (ADR 0001), una copia de otra persona o una añadida sin reemplazar. Cada tabla queda en una
versión posterior a todas las que tenía, así que un cambio o un borrado pendiente choca y se reaplica
encima (ADR 0003). Lo que no está en la copia ya no existe: un cambio pendiente sobre ello se rechaza y se avisa.
Si la respuesta de la restauración se pierde, el cliente no la repite: busca, después de la
revisión leída antes de enviarla, el `reset` con el identificador que mandó (`X-Restore-Id`). Si está, se restauró; si no,
dice que no lo sabe, porque podría seguir en camino. El servidor no restaura dos veces el mismo identificador: el
navegador reenvía por su cuenta una petición cuya conexión se corta.
Tampoco se queda en la cola lo que lleva intención (regla, confirmación, vínculo): si el servidor lo rechaza y, recién
descargado su estado, no tiene aquello de lo que depende (`serverMayHaveEffect`), se cierra y se avisa una vez
(`abandonIntentEffect`). Cualquier otro rechazo sigue esperando a que la persona reintente o descarte. Un vencimiento que
generó la app y nadie editó se cierra sin aviso (`OutboxEntry.automatic`, que se pierde al editarlo).
De las confirmaciones en dos pasos, una cuyo movimiento sí llegó se cierra sin aviso: el movimiento se queda.
La que se quedó a medias se vuelve a enlazar una sola vez cuando reaparece; si el servidor
ya no tiene su movimiento, queda otra vez por confirmar.

**Dos ediciones seguidas de la misma fila no chocan entre sí.** Cada una nace sobre la versión que se
veía, que puede ser anterior a otra propia, así que nunca viajan en el mismo envío. Al confirmarse una, la
misma transacción que la retira apunta en `OwnEdits` qué versión consumió y cuál dejó (`recordOwnEdits`).
La versión base se decide al reclamar el comando para enviarlo: si es una que los cambios propios ya han
dejado atrás, pasa a la última de ellos (`onOwnEdits`), aunque haya entrado en la cola después de
confirmarse el primero o desde otra pestaña. Solo cuentan las respuestas a comandos propios, nunca lo
descargado: una versión de otro dispositivo corta la serie. La serie se olvida tras un `reset` o si el
servidor retrocede, porque las versiones pueden repetirse. Si otro
dispositivo cambia la fila entre medias, el conflicto es real: se reaplica y, cuando el servidor lo acepta,
se avisa (si lo rechaza, solo sale el aviso de lo que no se guardó). Lo que hay que decir viaja en la
entrada de la cola (`OutboxEntry.reapplied`): avisa la pestaña que la envía, aunque sea tras recargar. El aviso dice que
se ha combinado solo si la fila del servidor conserva lo que se veía en los campos editados
(`OutboxEntry.seen`, `stillHolds`); si no, que se ha aplicado sobre una versión más reciente. Los comandos
de una intención o de un vínculo no se mueven así; los reconstruye su dueño.

**Los ajustes siguen la misma regla.** Son una sola fila, y cada cambio lleva solo los que toca: si
otro dispositivo cambió uno distinto quedan los dos. Como el servidor no devuelve la fila en ese
conflicto, `seen` se compara con el modelo de lectura, recién descargado (`settingsStillHold`), y por
eso los cambios de ajustes viajan de uno en uno.

**El calendario de una suscripción viaja entero.** Si la persona cambia la frecuencia, el inicio o el
próximo cobro, van los tres. El avance que hace la app sola manda solo las fechas y va marcado
(`OutboxEntry.automatic`): si choca con otro cambio se descarta y se recalcula en cuanto llega
lo del otro (`dropAdvance`), sin volver a crear los gastos que ya había hecho.

## Integraciones externas

El flujo completo —adaptador de proveedor, Registro externo, conciliación, vínculo de procedencia
y ocurrencias recurrentes— está en [integraciones](integrations.md); lo específico de Bitvavo, en
[bitvavo](bitvavo.md). Lo que toca a este documento:

- `integrationConnection`, `providerOperation` y `movementLink` son colecciones de **solo lectura**
  (`READ_ONLY_ENTITY_REGISTRY`, `READ_ONLY_COLLECTIONS`): viajan por bootstrap, `/api/changes`,
  exportación e importación, y no tienen comandos de cliente. El motor de integraciones y la
  conciliación publican la fila final con `recordReadOnlyChange(s)`
  (`src/lib/server/sync/read-only-changes.ts`), que sube una revisión y escribe todos los cambios
  juntos; el cliente los aplica con los validadores de `command-schemas.ts`.
- Las escrituras de una importación o corrección publican el Movimiento con `recordSyncChange` y el
  alta de la ocurrencia y el vínculo en la misma transacción de base de datos. Nunca se calcula una
  versión antes de escribir: viaja la versión real de la fila final, porque `/api/changes` descarta
  una versión antigua.
- `src/lib/client/state-projection.ts` deriva `Transaction.provenance` del vínculo, su Registro
  externo y la ocurrencia confirmada. El cliente no guarda columnas de proveedor en el Movimiento:
  la procedencia es solo esa lectura genérica.
- La resolución de ocurrencias (`src/lib/server/recurring/resolve-occurrence.ts`) es la misma para
  la confirmación por comando y para la conciliación. Una colisión de clave natural devuelve la
  ocurrencia canónica; el cliente adopta los ids devueltos por el servidor en la cola durable,
  retira el Movimiento optimista sustituido y conserva la edición local permitida (#657, #658).

## Concurrencia entre pestañas

Cola de comandos, generaciones de publicación e intenciones durables viven en una sola base de
IndexedDB por usuario (`src/lib/client/outbox.ts`). Enviar la cola y traer cambios se turnan entre
pestañas con un Web Lock por usuario (`withSyncLock`, en `src/lib/client/sync-connection.ts`); sin
esa API, el turno solo vale dentro de la página. Las demás escrituras no toman ese candado: solo las
excluye IndexedDB, que serializa sus transacciones entre pestañas. Por eso todo lo que debe ser
atómico frente a otra pestaña ocurre dentro de una transacción de esa base, nunca tras una lectura
previa: publicar un comando junto a la generación del movimiento o al paso de su intención, retirar
un comando confirmado y avanzar su paso, o comprobar que una regla no tiene ya un pendiente para ese
vencimiento.

Un comando se reconstruye siempre desde el estado actual, nunca desde una instantánea guardada.
La generación persistida por movimiento hace que una continuación tardía (un vínculo a una
cotización, una confirmación recurrente) o la otra pestaña no pise una edición ni resucite un
borrado.

Entre que un cambio se ve en pantalla y su comando entra en la cola, un repintado (la respuesta a
otro comando, un cambio de otro dispositivo) no lo encuentra ni en el servidor ni en la cola. Por eso
altas, ediciones y borrados se publican con `publishShown` (o `queueShown`, si hay varios pasos): el repintado
deja esas filas como están en pantalla, y las borradas siguen borradas. Dos escrituras de la misma fila entran en la cola en el orden
en que se hicieron, aunque la primera espere a una cuenta nueva.

Cerrar o recargar la página en ese intervalo pierde el cambio. La pantalla no espera a la cola, para que cada
gesto responda al momento; a cambio, mientras quede una escritura así el navegador pide confirmación al salir
(`warnBeforeLeaving`), y al quedarse la escritura termina. No cubre lo que no pasa por `beforeunload`:
Safari en iOS no lo lanza, y el sistema puede cerrar una pestaña en segundo plano sin preguntar.

Cerrar sesión borra las bases del usuario. Una pestaña que pierde así las suyas (o porque otra abre
una versión más nueva) cierra sus conexiones y se recarga: el servidor la lleva a `/login` o abre las
bases nuevas. La que cierra la sesión suelta sus conexiones antes de borrar, así que no se recarga.

La caché del modelo de lectura vive en otra base y es reconstruible: las confirmaciones se
incorporan a ella antes de retirar el comando. Si algo se interrumpe entre medias, el mismo
comando (mismo `commandId` y contenido) queda para un reenvío idempotente; solo un contenido
nuevo o un reintento explícito tras un rechazo definitivo usan un `commandId` nuevo, conservando
la identidad de la entidad.

El cursor puede ir por delante del modelo guardado: cuando lo recibido ya estaba, avanza solo él
(`advanceReadModel`), y únicamente sobre la copia que guardó esta pestaña. Con varios lotes por
enviar, el `State` se reconstruye al final; hasta entonces las filas confirmadas toman solo su
versión nueva, que es la base de la siguiente edición.

El arranque enseña primero esa caché y habla con el servidor después: la página trae la identidad
(`src/lib/client/page-identity.ts`), `init` avisa con `onReadable` en cuanto lo local está en el
`State`, y `startupPending` dice que el servidor aún no ha respondido. Lo que decide con datos que
otro dispositivo pudo cambiar (abrir el asistente, generar vencimientos) espera a esa respuesta.
La petición sale ya desde el `<head>` (`src/lib/client/early-bootstrap.ts`), sin esperar al código.
`/api/bootstrap` contesta `304` si el `ETag` guardado sigue valiendo; ese `ETag` se olvida en cuanto
se incorpora cualquier cambio a la copia, porque deja de ser la que el servidor describió.

Las peticiones de sincronización llevan un límite de 30 s sin recibir nada (`sendWithinSilence`), no de
duración total: mientras una petición espera, retiene el candado entre pestañas. Cada KB que se envía suma
1 s, porque mientras sube no llega nada. Al vencer cuenta como un corte de red: el envío sigue en la cola y
se repite con el mismo `commandId`, por si el servidor lo aplicó. `loadSession`, que pregunta quién es la persona
cuando la página no lo trae, lleva el mismo límite y falla como sin red.

Si el servidor responde 401, la sesión ha caducado (`sessionExpired`). Se puede seguir editando: los
cambios entran en la cola de ese usuario (`isReady`), pero no sale ninguna petición de sincronización
(`canReachServer`) hasta que vuelve a entrar. Al recuperar el foco o la visibilidad, la pestaña
pregunta a `/api/session` como ese usuario: si ya entró desde otra, se recupera y sincroniza; si entró
otro o no hay red, sigue caducada. Una franja lo avisa y lleva a `/login`. La cola nunca
cambia de dueño: cada usuario tiene su base y cada envío lleva su `X-Finance-User-Id`, que el
middleware compara con la sesión.

ADR 0003 rebasa contra la versión, no contra una edición posterior. Por eso las escrituras de una
misma regla recurrente se publican en orden de aceptación y ninguna sale mientras otra anterior
siga sin resolver. Cada módulo detalla sus garantías en su cabecera: `movement-publication.ts`,
`durable-intents.ts`, `instrument-link.ts`, `recurring-write.ts` y `recurring-rule-write.ts`.
