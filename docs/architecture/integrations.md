# Integraciones de proveedores y conciliación

Una integración convierte hechos de un sistema externo en Movimientos sin duplicarlos ni mezclar
su vocabulario con el de la app. Los términos están en [GLOSSARY.md](../../GLOSSARY.md); las
decisiones, en la épica #653 y sus hijas. Lo específico de Bitvavo vive en
[bitvavo](bitvavo.md) y la sincronización de entidades, en [sync](sync.md).

## Flujo

```text
proveedor → Adaptador de proveedor → Registro externo → conciliación → Movimiento u Ocurrencia recurrente
```

1. El **Adaptador de proveedor** habla con el proveedor, valida sus credenciales y ajustes y
   traduce sus operaciones a **Registros externos** normalizados con identidad estable.
2. El motor común guarda el Registro externo, lo clasifica como compatible, pendiente de revisión o
   incompatible y, en la vista previa o en el sync, consulta la política de conciliación.
3. La conciliación aplica una decisión en una transacción: crea un Movimiento, cumple o enlaza una
   **Ocurrencia recurrente**, enlaza un Movimiento manual o deja el registro en revisión o como
   incompatible. El **Vínculo de procedencia** une como mucho un registro con un Movimiento.
4. Los cambios del Movimiento y de la ocurrencia se publican en el log de sync; la conexión, el
   Registro externo y el Vínculo de procedencia se publican como entidades de solo lectura.

El proveedor es dato, nunca una rama del esquema ni del código común. Los módulos comunes no
contienen nombres ni tipos de proveedores concretos; las pruebas de frontera
`tests/unit/integration-boundaries.test.ts` y `tests/unit/provider-registry.test.ts` lo vigilan.

## Piezas

- **Contrato del adaptador** (`src/lib/server/integrations/contract.ts`): id, presentación,
  capacidades, ajustes, credenciales, validación de cuenta y credenciales, rango inicial, lectura
  de un intervalo, resolución opcional de instrumento o mapeo y reinicio de cursor. Los errores
  tipados y saneados están en `src/lib/server/integrations/errors.ts`.
- **Registro** (`src/lib/server/integrations/registry.ts`): registro explícito por id mediante
  `registerProviderAdapter`. El módulo del adaptador se registra al importarse; el motor solo
  resuelve ids registrados.
- **Motor común** (`src/lib/server/integrations/engine.ts`): conexión, credenciales cifradas,
  reserva por conexión, cursor, vista previa, confirmación, sync incremental y desconexión.
- **Sincronización automática** (`src/lib/server/integrations/automatic-sync.ts`): planificador del
  proceso y pasada por todas las conexiones, siempre a través del motor.
  `src/lib/server/provider-adapters.ts` importa los adaptadores para que estén registrados sin que
  nadie abra la ruta de un proveedor.
- **Persistencia** (`src/db/schema/integrations.ts`,
  `src/db/repositories/integrations.ts`, `src/db/repositories/integration-credentials.ts`):
  conexiones, vistas previas, registros externos, vínculos de procedencia y auditoría.
- **Conciliación** (`src/domain/reconciliation/` para el emparejamiento y la política puros;
  `src/lib/server/reconciliation/plan.ts` para decidir qué hacer con un registro según lo guardado,
  también puro; `src/lib/server/reconciliation/service.ts` para leer y aplicar): no conoce proveedores ni
  reloj. La vista previa describe el plan y la importación lo aplica, cada una con su propia lectura.
- **Ocurrencias** (`src/lib/server/recurring/occurrences.ts`,
  `src/lib/server/recurring/resolve-occurrence.ts` y el calendario puro en
  `src/domain/recurring/`): identidad, materialización y resolución idempotente compartida entre
  comandos y conciliación.
- **Sincronización** (`src/lib/server/sync/read-only-changes.ts`,
  `src/lib/server/sync/command-schemas.ts`, `src/lib/server/sync/entity-registry.ts`): publicación
  de las entidades de solo lectura y de los cambios de Movimiento y ocurrencia.
- **Presentación** (`src/neon/providers/`, `src/domain/integrations/types.ts`): registro de proveedores
  de la interfaz, vista previa, estado de conexión, bandeja de conciliación y procedencia genérica.

## Identidad, unicidad y adopción

- Una **conexión** (`integration_connections`) pertenece a una persona y a un proveedor, con su
  cuenta local, ajustes no secretos, cursor, último intento, último éxito, contadores y aviso de
  atención. Las columnas de reserva son internas del servidor y no salen en respuestas,
  bootstrap ni exportación.
- Las **credenciales** (`integration_credentials`) son una por persona y proveedor y se guardan
  cifradas con AES-256-GCM y clave versionada (`DATA_ENCRYPTION_KEY`,
  `DATA_ENCRYPTION_KEY_VERSION`, `DATA_ENCRYPTION_KEY_PREVIOUS`). Nunca viajan en respuestas,
  bootstrap ni exportación, y los errores no repiten su contenido ni cuerpos del proveedor.
- Un **Registro externo** (`provider_operations`) tiene identidad única por conexión y
  `externalId` de su proveedor: `(connection_id, external_id)`. Una corrección actualiza esa misma
  fila; un reintento no crea otra. Los decimales se guardan como texto decimal canónico
  (notación plana, sin exponente), con el precio unitario normalizado como en #505. Un registro
  incompatible conserva solo identidad, instante si se conoce y motivo.
- Un **Vínculo de procedencia** (`movement_links`) es uno a uno: `transaction_id` y
  `provider_operation_id` son únicos. Guarda proveedor, conexión, motivo, confianza e instante de
  enlace. El rol de todos los flujos actuales es `origin`; la base admite `mirror`, sin flujo que lo
  use: lo enviado a Stock Events va en [su propia tabla](#envío-a-stock-events).
- Una **Ocurrencia recurrente** tiene id propio y clave natural única
  `(user_id, recurring_rule_id, due_date)`. Crear una ocurrencia ya existente devuelve la canónica
  sin insertar otra; un Movimiento tiene como máximo una ocurrencia (`transaction_id` único). Una
  ocurrencia cumplida conserva la instantánea de su regla y plantilla y sobrevive a editar o
  borrar la regla; al borrar la regla se cancelan o eliminan las abiertas no cumplidas. La
  resolución idempotente (`resolve-occurrence.ts`) devuelve los ids canónicos también en caso de
  conflicto, y el cliente adopta esos ids en su cola durable, retira el Movimiento optimista
  duplicado y conserva las ediciones locales permitidas (#657, #658).
  Una regla que el repositorio rechaza (una inversión guardada antes de exigir cuenta destino) no se
  materializa ni avanza su calendario, y no detiene la vista previa ni el sync.
- Una **vista previa** (`integration_previews`) tiene identidad propia, versión de la conexión,
  rango, instantánea de operaciones y resoluciones canónicas guardadas. Si dos escrituras chocan
  con una restricción única, la transacción de conciliación se reintenta una vez y converge a la
  fila canónica.

## Conexión, reserva, cursor y vista previa

Configurar una conexión valida los ajustes con el adaptador, exige una cuenta local viva y no
archivada que cumpla la regla del proveedor, valida la credencial contra el proveedor antes de
guardarla y exige credencial nueva o ya guardada. La cuenta vinculada no puede cambiar después de
la primera importación completada. Guardar sin clave conserva la credencial; guardar una clave
nueva limpia el aviso de atención sin tocar cursor ni registros. Los ajustes y la credencial se
guardan en una transacción, junto con el cambio de la conexión y la auditoría. Si el adaptador
declara que el cambio de ajustes invalida el historial, el cursor se anula.

La reserva (`lock_token`/`lock_until`) es de base de datos, por conexión, con diez minutos de
vida y renovación entre operaciones: impide confirmar, sincronizar o desconectar a la vez desde
otra pestaña o instancia. Configurar no toma la reserva, pero una configuración nueva cambia la
versión de la conexión, deja inválida cualquier vista previa anterior e impide que un sync o una
confirmación en curso escriba el cursor: el siguiente sync relee desde el que dejó la configuración.
Un intento que leyó la versión anterior tampoco anota su fallo en la conexión, para que el rechazo de la
clave vieja no detenga la nueva; si acaba bien, no da por probada una clave recién reemplazada.

- **Vista previa inicial**: lee del `initialFrom` del adaptador hasta ahora, con cursor nulo;
  materializa las ocurrencias vencidas antes de emparejar; pide al servicio común una propuesta
  por registro sin escribir nada; guarda la vista previa. Muestra propuestas automáticas,
  operaciones que exigen elegir una resolución y las incompatibles con su motivo. No admite
  seleccionar operaciones sueltas fuera de la vista previa.
- **Confirmación**: comprueba que la configuración no cambió, valida todas las resoluciones
  (cada candidato resuelto, sin repeticiones y dentro de la vista previa), reserva la vista previa
  y aplica cada registro con la conciliación común. Un reintento parcial conserva las mismas
  resoluciones y reconoce lo ya aplicado por identidad; una vista completa no vuelve a importar.
  Al cerrar el rango avanza el cursor hasta el mayor instante de la vista previa (nunca hacia
  atrás), guarda contadores y estado, y deja la conexión lista para sincronizar.
- **Sync incremental**: requiere la importación inicial completada. Lee desde
  `max(initialFrom, cursor - solapamientoDelAdaptador)` hasta ahora, donde el solapamiento lo
  declara cada adaptador. Con `retryIncompatible` («Reintentar omitidas») amplía el inicio hasta
  el registro omitido más antiguo (sin pasar del `initialFrom`) y vuelve a consultar al
  proveedor; nunca reproduce un payload guardado. Clasifica cada registro por
  `(connection_id, external_id)`; al cerrar el rango avanza el cursor al mayor instante entre el
  cursor actual, los registros y el `nextCursor` opcional del adaptador. Un fallo registra el
  intento con un mensaje saneado y no mueve el cursor; el reintento no duplica nada.
- **Sync automático**: el servidor hace una pasada un minuto después de su primera petición (la del
  healthcheck basta) y otra cada 15 minutos (`src/config/automatic-sync.ts`), aunque nadie tenga la app
  abierta. Recorre en secuencia las conexiones con la primera importación completada, cuenta vinculada sin
  archivar, credencial guardada, proveedor registrado y sin `needsAttention`; una conexión restaurada desde una
  exportación no tiene credencial y se salta. El fallo de una no detiene las demás y se reintenta en la
  pasada siguiente; con la clave rechazada no se reintenta hasta que la persona la reemplace. Si la
  reserva está ocupada, la salta sin anotar un intento, y dos pasadas del mismo proceso no se solapan.
  `listAutomaticSyncConnections` es la única lista: de ella sale también `syncsAutomatically`, el dato
  con el que el panel anuncia que la conexión se sincroniza sola. No corre en mantenimiento, con `TEST_AUTH_ENABLED=true` ni en `astro dev`.
- **Rastro del sync automático**: si no crea, actualiza ni omite nada nuevo y el estado es el mismo,
  solo actualiza la fila de la conexión (instantes y cursor; conserva los contadores), sin cambio de sync ni
  auditoría, porque `sync_changes` no se poda. Un fallo idéntico al último anotado tampoco se vuelve a
  auditar, salvo que antes de fallar importara algo. Con novedades publica y audita como el manual, con `automatic: true` en el detalle. Los
  fallos inesperados van a Sentry con `reportBackgroundFailure`, con su causa y sin datos de la
  conexión: uno por conexión hasta que cambie o se recupere. La causa no llega a `last_error`, a la
  auditoría ni a la respuesta HTTP.
- **Estados y contadores**: `success`, `warning`, `failed` y `attention`; los contadores públicos
  son creadas, actualizadas, sin cambios y omitidas. El estado es `warning` si a la conexión le
  queda alguna operación omitida (incompatible y sin vínculo). Un error de credencial deja `needsAttention` y la interfaz
  deshabilita «Sincronizar ahora» hasta reemplazar la clave. Los límites de frecuencia, reintentos
  y tiempos de espera del HTTP son del adaptador; su error tipado se guarda saneado.
- **Desconexión**: borra configuración, credencial (si no quedan otras conexiones de ese
  proveedor), vistas previas y registros sin vínculo; conserva la fila de conexión vacía y todos los
  registros vinculados, también los que están en revisión, para que una reconexión reconozca
  los Movimientos por identidad en lugar de duplicarlos. Los Movimientos se conservan.

La auditoría (`integration_audit_events`) registra configuración, lectura de credencial, sync,
desconexión y migración con su resultado y, como mucho, contadores, banderas o el mensaje saneado.
Nunca guarda secretos ni cuerpos del proveedor.

## Conciliación

La compatibilidad la declara el adaptador por registro (`compatible`, `pending_review` o
`incompatible`, siempre con motivo si no es compatible). El servicio añade incompatibilidad si un
decimal no es válido, falta la cuenta local de la conexión, falta el Instrumento en el catálogo o
no hay cuenta de inversión disponible; un símbolo ambiguo o un `pending_review` del adaptador
queda en revisión.

Un registro ya leído y sin cambios conserva su Instrumento guardado y no vuelve a llamar a `resolve`,
salvo que vaya a convertirse ahora en Movimiento: así no reaparece un Instrumento que la persona quitó.
Si el registro trae su propio Instrumento, manda el del proveedor.
En los demás, la resolución del Instrumento ocurre antes del emparejamiento: primero el `resolve` opcional del
adaptador (puede devolver un Instrumento o mapeos); si no, el servicio busca el símbolo normalizado
en el catálogo por símbolo visible o ticker de cotización. Un único Instrumento se acepta; varios
dejan el registro en revisión; si no hay ninguno queda incompatible salvo que el adaptador lo
haya resuelto o creado. Un Instrumento nuevo se crea en el catálogo sin consultar proveedores
externos (ADR 0012).

La política versionada (`src/domain/reconciliation/policy.ts`, versión 1) fija la ventana de tres
días naturales alrededor del vencimiento de una ocurrencia (o de la fecha de su Movimiento, si está
cumplida sin registro externo) —recortada al punto medio con las
ocurrencias vecinas de la misma regla para que una fecha no caiga en dos ventanas— y tolera 0.02
en el importe de un Movimiento manual, además del histórico bruto+comisión de venta. El
emparejador puro solo considera ocurrencias pendientes o cumplidas y Movimientos manuales de
inversión sin vínculo externo ni de ocurrencia, con misma cuenta local, lado, Instrumento o
símbolo normalizado y, en Movimientos manuales, misma fecha y divisa:

- una única ocurrencia candidata de alta confianza y ningún Movimiento manual candidato se
  **enlaza automáticamente**;
- una coincidencia con Movimiento manual, con varios candidatos o con duda queda **en revisión**
  con sus propuestas; nunca se crea otro Movimiento ni se enlaza sola;
- sin candidatos se **crea** un Movimiento importado;
- un registro incompatible se guarda como tal, sin Movimiento ni vínculo.

Una compra puede importarse antes de que exista su vencimiento: la regla se escribió después, o el día aún no
había empezado en UTC. Tras cada sync, `fulfilOccurrencesWithImports` busca esas compras para las ocurrencias
abiertas, con los mismos criterios, y cumple la ocurrencia con el Movimiento que ya estaba; este toma la
categoría, el mes y la descripción del plan donde la persona no puso nada. La del mismo día se enlaza al momento. La
de otro día podría ser una compra suelta con la del plan aún por llegar: espera a que pase la ventana y tiene que
ser la única. Con duda, la ocurrencia sigue en «Por confirmar». Un registro para el que la persona eligió crear un
Movimiento teniendo una ocurrencia propuesta queda con confianza `explicit` y no se vuelve a ofrecer.

Lo que queda en duda se pregunta al confirmar la ocurrencia («Bitvavo ya trajo esta compra en 2 partes»), y
«Confirmar todo» lo deja fuera. `importedPurchase` (`src/domain/reconciliation/imported-purchase.ts`) busca con la
misma ventana las compras importadas libres cuyas cifras cuadran: una sola o todas las de un instante, un día o la
ventana, nunca una combinación suelta. Cuadran los títulos tecleados (diferencia de hasta el 0,1 %) o el importe previsto o
tecleado, con comisión o sin ella (2 céntimos por parte, que se redondea por separado). «Es la misma»
(`fulfilOccurrenceWithParts`) no crea nada: cumple la ocurrencia con la parte mayor, igual que el sync, y deja las demás
con confianza `explicit` para que no se ofrezcan a otra. Necesita conexión. «Apuntar igualmente» crea el movimiento con
`notImported`; en una regla solo con importe pide antes los títulos, que «Es la misma» no necesita, y no vuelve a preguntar. Apuntado sin conexión, si el sync enlaza antes la ocurrencia, al volver la red manda lo enlazado.

En el orden contrario (la operación ya importada y la persona la apunta después), el alta avisa antes
de guardar con los mismos criterios (`importedTwin`, `src/domain/reconciliation/imported-twin.ts`) y
deja elegir. Lo apuntado sin conexión, o antes de que lo importado llegue a ese dispositivo, se guarda
siempre y se compara después: `possibleTwins` lo calcula en la proyección del cliente, sin guardar nada,
con cada movimiento a mano cuyo `notImported` es `false`. «Es la misma» (`mergeImportedTwin`) deja uno:
el apuntado a mano, con el vínculo y las cifras del registro, o el importado si cumplía una ocurrencia.
«Son dos» pone `notImported`, que es del movimiento y no del par, viaja en su comando y en la copia y no
se quita. También lo ponen «Apuntar igualmente» en el alta y, en las propuestas de movimiento manual,
crear un Movimiento o enlazar una ocurrencia. Una fila sin el campo (caché o copia anteriores) no se pregunta.

Lo que pide atención en una conexión (clave rechazada u operaciones en revisión) lo decide
`connectionsToAttend` (`src/domain/integrations/attention.ts`) sobre las entidades de solo lectura, y
de ahí lo leen el panel, la tarjeta de Conexiones e Inversión, sea cual sea el proveedor. Un rechazo de
la clave se publica en el registro de cambios para que llegue a las páginas ya abiertas.

Si la persona borra el último Movimiento manual que era candidato de un registro en revisión y ese parecido era el
único motivo guardado, el registro se importa como uno sin candidatos (`importUnmatchedReviews`, al aplicar el
borrado y en su propia transacción). Con otro motivo, con otro candidato o si no se puede importar, sigue en
revisión. Deshacer el borrado crea el movimiento con otro id, y entonces se pregunta si es el importado.

La incompatibilidad guardada no es definitiva: cada lectura del proveedor vuelve a evaluarla. Si el
adaptador la declara otra vez, sigue incompatible; si la causa era local (faltaba la cuenta de
inversión, el Instrumento…) y ya está resuelta, el registro se concilia como uno nuevo.

La vista previa, el sync y la bandeja de conciliación usan la misma política y el mismo servicio.
Las decisiones explícitas son crear, enlazar una ocurrencia o enlazar un Movimiento manual; la
bandeja `GET/POST /api/integrations/reconciliation` lista los registros en revisión y aplica la
decisión con el mismo servicio, de forma idempotente.

Al aplicar:

- **Enlazar una ocurrencia**: si sigue pendiente, crea el Movimiento con la plantilla local de la
  ocurrencia (cuenta, cuenta destino, categoría, descripción y mes elegidos localmente) y los
  valores financieros del Registro externo; si ya estaba cumplida, reutiliza su Movimiento
  canónico. En ambos casos cumple la ocurrencia y crea el Vínculo de procedencia con motivo
  «Ocurrencia recurrente» (automático o resolución explícita). Un conflicto deja intacta la
  ocurrencia.
- **Crear un Movimiento importado**: usa la cuenta de la conexión como origen, resuelve la cuenta
  de inversión destino (la de la conexión si es de inversión, si no la última del mismo
  Instrumento, la de igual nombre o la única disponible), sin categoría y con descripción
  derivada. El vínculo nace con motivo «Importación».
- **Enlazar un Movimiento manual**: actualiza solo los campos financieros del Movimiento y crea el
  vínculo con motivo de resolución explícita y confianza explícita.

Una corrección posterior del proveedor actualiza el Registro externo y los campos financieros del
Movimiento vinculado, conserva la Cuenta, la cuenta destino, el Instrumento y los metadatos
locales, y publica el cambio con la versión final de la fila. Si la corrección deja el registro
pendiente de revisión o incompatible, el vínculo existente no se pierde: el registro pasa a
`pending_review` hasta que se resuelva. Sale de la bandeja de dos formas: el proveedor vuelve a
declararlo compatible, aunque sea con los mismos valores, y se aplican al Movimiento; o la persona
decide mantener el Movimiento vinculado, que no se toca. En ese caso el registro se guarda como
`incompatible` con su vínculo y su motivo, no cuenta como omitido y no vuelve a revisión mientras el
proveedor envíe los mismos valores y el motivo sea el mismo. Un registro ya vinculado no puede pasar
a otro Movimiento desde la bandeja: el servicio lo rechaza y sigue en revisión, porque el Movimiento
anterior quedaría suelto y duplicaría la operación. Un Registro externo sin cambios devuelve el
vínculo actual sin escribir. Registrar el Movimiento, la ocurrencia, el vínculo y los cambios de sync ocurre en
una única transacción.

### Campos del proveedor y campos locales

El proveedor gobierna los campos financieros del Movimiento importado: instante (fecha y hora),
importe, divisa, lado, títulos, precio unitario y comisión. La persona sigue editando en local la
descripción, la categoría, si está declarado y el mes contable; la Cuenta, la cuenta destino y el
Instrumento se conservan en las correcciones. Vincular otro Instrumento a un Movimiento ya
vinculado tiene su propia operación (`src/lib/server/integrations/movement-link.ts`), que no toca
los campos financieros; el panel actual no ofrece control para ello. Un Movimiento con vínculo
externo no se borra desde los comandos.

La proyección del cliente deriva `Transaction.provenance` del vínculo, del Registro externo y de
la ocurrencia confirmada. El detalle del Movimiento muestra la insignia del proveedor, la sección
genérica «Operación remota» (proveedor, identificador, lado, títulos, precio, comisión, total y
datos del vínculo), la comparación planificado/ejecutado cuando viene de una ocurrencia y el
historial de la regla. Ninguna vista genérica conoce un proveedor concreto; el nombre visible sale
del registro de proveedores de la interfaz (`providerDisplayName`).

## Sincronización y datos

Las conexiones, los Registros externos y los Vínculos de procedencia son entidades de solo lectura
(`READ_ONLY_ENTITY_REGISTRY` en `src/lib/server/sync/entity-registry.ts`, con sus colecciones en
`command-schemas.ts`). No tienen comandos de cliente: viajan por bootstrap, `/api/changes`,
exportación e importación, y el servidor los publica con `recordReadOnlyChange(s)`. La exportación
incluye las filas de integración sin credenciales y la importación remapea sus referencias. La
vista previa y la auditoría son estado interno del servidor y no forman parte del respaldo.

El motor y la conciliación escriben las entidades de solo lectura y los cambios de sync de
Movimiento/ocurrencia con la versión final en la misma transacción. Los clientes aplican los
cambios de solo lectura con los validadores de `command-schemas.ts` y los conservan en el modelo de
lectura; el cliente no los edita. Ver [sync](sync.md) para el camino general de una entidad.

## Envío a Stock Events

Stock Events es un destino, no un proveedor: no importa nada. Recibe las compras y ventas por dos
caminos que comparten una cola, `stockevents_deliveries`, y el código
`src/lib/server/stockevents-deliveries.ts`:

- **Lo que importa el servidor**, si la persona lo enciende (`stockeventsImportedTrades`). La
  conciliación encola el movimiento que crea en su misma transacción, y solo si se ejecutó desde que se
  encendió (`stockevents_imported_since`, que pone el servidor; cuenta la ejecución, no la importación),
  hay clave, el envío general está activo y el activo tiene lista. Enlazar con un movimiento que ya
  existía no crea nada, así que no encola; uno en revisión no encola hasta que se decide.
- **Lo que la persona apunta o confirma**, que envía la petición del navegador en el momento.

Después de un import o de una decisión de la bandeja se envía en segundo plano, y la pasada del sync
automático vacía lo demás: reintentos y lo que dejó un reinicio. El movimiento, los ajustes y el mapeo se
leen al enviar; si el movimiento ya no existe o ya no toca enviarlo, el envío se descarta.

**Una vez por compra.** La fila es única por movimiento y por ocurrencia recurrente, así que confirmar en
el navegador un vencimiento que el servidor ya cumplió no lo repite, ni al revés. Quien envía reserva la
fila diez minutos; otro proceso solo la toma si esa reserva vence. Cada intento lleva la misma
`Idempotency-Key` (`finance-tracker-<id del movimiento>`), guardada en la fila: un corte después de crearla
allí se repite sin duplicar, porque Stock Events guarda las claves para siempre. Si el movimiento o su
activo cambiaron entre medias responde `409 idempotency_key_conflict`: la compra ya está allí y cuenta
como enviada, con los datos del primer intento. Si «Es la misma» une dos
movimientos, se unen sus envíos.

Una recurrente confirmada en el navegador se envía entera, y el proveedor puede traerla en partes: la
primera se enlaza y las demás quedan en revisión. Al crear una de estas no se envía si cabe en lo que
queda de lo enviado para esa ocurrencia (`gross_minor`, títulos por precio, sin comisión). Si no cabe, o
si lo enviado fue solo la primera parte, se envía.

**Fallos.** Red, 5xx, 408, 425, 429 y los demás 409 se reintentan a los 10 minutos, 1, 4 y 12 horas; después queda como
fallido. Un 401 o 403 detiene todos los envíos de esa persona hasta que cambie la clave o pulse
«Reintentar». Otro 4xx queda como fallido. La fila guarda el tipo de fallo y el estado HTTP, nunca la clave
ni lo que contesta Stock Events.

La cola no entra en la copia de seguridad: describe lo hecho en otro servicio. Restaurar la vacía y cuenta
«desde que se encendió» a partir de ese momento, para no enviar lo que trae la copia ni lo que se reimporte
después.

## Añadir un proveedor

No hace falta una tabla ni un comando nuevo: las tablas genéricas ya se indexan por el id de
proveedor y la conciliación es común. Los pasos son:

1. **Implementar el contrato**. Crea el módulo del adaptador junto a su cliente HTTP y su contrato
   contable, como `src/lib/server/bitvavo/adapter.ts`. Elige un `id` estable, su `presentation`
   opcional y declara sus
   `capabilities` (`overlapMs`, `compatibility: 'per-record'`, `resolvesInstrument`,
   `resolvesMappings`), `parseSettings`, `parseCredentials`, `validateAccount` si aplica,
   `validateCredentials`, `initialFrom`, `fetchRange`, `resolve` si aplica y `shouldResetCursor` si
   aplica. Los errores deben ser los tipos de `src/lib/server/integrations/errors.ts`: credencial
   rechazada, límite de frecuencia con `retryAfterMs`, fallo de proveedor con `retryable`, o
   entrada inválida; los mensajes no repiten secretos ni cuerpos del proveedor. Devuelve registros
   normalizados con `externalId` estable, `executedAt` ISO UTC, zona IANA, lado `buy`/`sell`,
   símbolo, decimales canónicos, divisa y compatibilidad por registro; un incompatible solo lleva
   identidad, instante si existe y motivo. Registra el adaptador con `registerProviderAdapter`
   desde su propio módulo e impórtalo en `src/lib/server/provider-adapters.ts`: así está registrado
   en cuanto arranca el servidor y entra en la sincronización automática.
2. **Apoyarse en el motor**. Configura y sincroniza con `configureIntegration`,
   `previewIntegration`, `confirmIntegrationPreview`, `syncIntegration` y
   `disconnectIntegration` de `src/lib/server/integrations/engine.ts`. No copies la reserva, el
   cursor, la vista previa, la auditoría ni la publicación de cambios. Una fachada fina puede
   traducir ajustes propios (como hace `src/lib/server/bitvavo/import.ts` con la zona horaria) y
   la ruta `src/pages/api/integrations/bitvavo.ts` es el ejemplo de endpoint.
3. **Registrar la presentación**. Añade una entrada a `PROVIDERS` en
   `src/neon/providers/index.ts` con `info` (`id`, `order`, nombre, iniciales, descripción y
   acción), `loadPanel`, opcionalmente `page` (su página en Configuración, si no le basta un panel), `setupText` y `dataImport` (descripción, icono y componente
   de importación). La tarjeta de Configuración → Conexiones, los orígenes de importación y el
   nombre visible de la procedencia salen de ahí; el panel debe reutilizar `NeonConnectionState`,
   los helpers de `src/neon/providers/preview.ts`, `NeonReconciliationInbox` y la procedencia del
   detalle en lugar de duplicar estados o nombres.
4. **Probar el adaptador**. Añade un test que llame a `describeProviderAdapterContract` de
   `tests/fixtures/provider-adapter-contract.ts` con un sujeto que cubra ajustes y credenciales
   válidos e inválidos, cuenta, validación aceptada y rechazada, rango inicial, reinicio de cursor,
   registros normalizados y decimales exactos, compatibilidad declarada, límite de frecuencia,
   timeout, fallo de proveedor y fugas prohibidas. Usa `tests/fixtures/fake-provider-adapter.ts` y
   `tests/integration/server/fake-provider-flow.test.ts` como ejemplo de un proveedor inventado que
   recorre el motor y la conciliación sin red. Añade tests de integración con SQLite real para lo
   específico del proveedor y, si tiene interfaz propia, su componente/recorrido E2E. Las pruebas
   de frontera impedirán que su nombre aparezca en módulos comunes.
5. **No crear un ADR ni un tipo por proveedor**. Si el vocabulario o el contrato común necesitan un
   cambio, se discute en la épica y se aplica a todos los adaptadores.

## Comandos de referencia

```bash
# Contrato reutilizable de adaptadores (incluye Bitvavo y el adaptador falso)
bunx vitest run tests/integration/server/integrations-contract.test.ts
bunx vitest run tests/integration/server/integrations-engine.test.ts
bunx vitest run tests/integration/server/fake-provider-flow.test.ts
bunx vitest run tests/integration/server/automatic-sync.test.ts tests/integration/server/automatic-sync-startup.test.ts

# Conciliación: dominio puro, servicio y API genérica
bunx vitest run tests/unit/reconciliation-matcher.test.ts
bunx vitest run tests/integration/server/reconciliation.test.ts
bunx vitest run tests/integration/server/api/reconciliation.test.ts

# Bitvavo y sus fronteras
bunx vitest run tests/integration/server/bitvavo.test.ts tests/integration/server/bitvavo-sync.test.ts tests/integration/server/bitvavo-migration.test.ts
bunx vitest run tests/unit/bitvavo-contract.test.ts
bun run test:e2e:sync tests/e2e/bitvavo.spec.ts

# Documentación y cambios
bun run check:docs
bunx vitest run tests/unit/docs-links.test.ts tests/unit/documented-paths.test.ts
```
