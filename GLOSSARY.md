# Finance Tracker

Gestor de finanzas personales multiusuario. Los datos viven en SQLite (modelo relacional, _sync_)
y el cliente trabaja offline-first contra una cola de comandos.

## Language

**Comando**:
Una intención de mutación sobre una entidad (`create` / `update` / `remove`) que el cliente
encola y el servidor aplica. Es la única vía de escritura.
_Avoid_: mutación, acción, evento

**Cola de comandos**:
El buffer local FIFO de comandos pendientes de confirmar por el servidor.
_Avoid_: outbox (en prosa; el módulo sí se llama así), buffer

**Proyección**:
La construcción del estado que consume la UI desde las filas relacionales que devuelve el
bootstrap, con los comandos aún en cola aplicados encima: cada fila se decodifica tal cual la
guarda el servidor y la cola se le superpone. No hay traducción entre modelos, porque el estado
es el del servidor.
_Avoid_: hidratación, mapeo

**Mes contable**:
El mes en el que cuenta un movimiento ("Cuenta en el mes"). Por defecto es el de su fecha; si el
usuario elige otro se persiste con el movimiento y sobrevive a la sincronización.
_Avoid_: mes del movimiento, mes de imputación

**Informe**:
El resumen financiero imprimible de un periodo del informe: totales, categorías, últimos
movimientos y posición global.
_Avoid_: reporte (es una incidencia enviada a GitHub), extracto

**Periodo del informe**:
El rango de fechas, ambas incluidas, que delimita un informe. Se filtra por la fecha del
movimiento, nunca por su mes contable.
_Avoid_: mes del informe, cierre (es un punto de valoración de la cartera)

**Operación**:
La compra, venta o apertura que da contenido a un movimiento de inversión: instrumento,
títulos, precio unitario y comisión, y el **cambio** si se hizo en otra divisa. Apunta siempre a un instrumento y toda Operación pertenece a
un Movimiento con su cuenta de inversión destino obligatoria. Forma parte del Movimiento, nunca es
una entidad aparte.
_Avoid_: trade suelto, detalle, operación externa

**Movimiento de apertura**:
El movimiento de inversión que recoge los títulos que ya se tenían al empezar a apuntarlos:
fecha, títulos y precio de coste, sin dinero que salga de ninguna cuenta (importe cero). Es la
única fuente de los títulos iniciales de una posición.
_Avoid_: saldo inicial de títulos, holding manual

**Plantilla de movimiento**:
El conjunto de datos que describe qué movimiento hay que crear: tipo, importe, categoría,
descripción, cuenta y, si es de inversión, la operación y la cuenta de inversión destino o, si es de ahorro, la cuenta destino. Una regla recurrente es una plantilla
más un calendario; un movimiento pendiente es una plantilla más una fecha; un movimiento es una
plantilla ya ocurrida.
_Avoid_: borrador, payload

**Ahorro**:
Un movimiento que aparta dinero de una cuenta de efectivo a otra, también de efectivo. Lleva
cuenta origen y cuenta destino, que deben ser distintas; el patrimonio no cambia, sólo dónde está
el dinero. Tiene sus propias categorías y su propio presupuesto, y se suma a la inversión como
dinero apartado de lo gastable.
_Avoid_: transferencia, traspaso, inversión de bajo riesgo

**Objetivo de ahorro**:
Un objetivo creado por el usuario cuyo progreso es la suma de los ahorros de una categoría de
ahorro, incluidos los anteriores a su creación. Puede tener un mes límite y una aportación
mensual prevista, que fija «Repartir el ahorro»; con ellos se calcula cuándo llega. El mes en curso
cuenta como disponible mientras no tenga ahorro, salvo que el objetivo se haya creado en él. Los
objetivos de patrimonio (corto, medio y largo plazo) se siguen midiendo contra el patrimonio y no se ligan a una categoría. Se guardan por su
slot y solo existen si hay fila en el servidor: el cliente no inventa importes para un slot sin fila.
_Avoid_: meta de ahorro, objetivo ligado a una cuenta

**Cuenta**:
Un sitio donde hay dinero, con un tipo: efectivo, inversión o pasivo. Las tres listas de la
interfaz son vistas filtradas de lo mismo. Una cuenta de inversión (Trade Republic, Bitvavo…)
contiene posiciones, no es un activo ni lleva símbolo. Al crearla o renombrarla se crea, si no
existe, una categoría de inversión con su nombre.
_Avoid_: activo de inversión y pasivo como entidades propias

**Cursor de sincronización**:
La revisión hasta la que este dispositivo ha aplicado cambios. Sólo avanza al recibir cambios,
nunca al confirmarse un envío propio.
_Avoid_: versión, revisión (a secas)

**Celda de presupuesto**:
El importe presupuestado para una combinación de categoría, año y mes. Su identidad son esos
tres datos.
_Avoid_: entrada de presupuesto, budget entry

**Mes**:
El mes del calendario como número de 1 (enero) a 12 (diciembre), igual en el cliente, los comandos
y la base de datos. Un mes de 0 a 11 es un error.
_Avoid_: índice de mes, mes 0-based

**Snapshot de patrimonio**:
La foto de todos los saldos en un mes concreto de un año concreto. Su identidad es (año, mes);
sin los saldos no es un snapshot.
_Avoid_: corte, balance mensual

**Regla recurrente**:
Una plantilla de movimiento más un calendario. Cada vencimiento genera un movimiento pendiente.
_Avoid_: automatización, programación

**Compra recurrente**:
Una regla recurrente cuya plantilla lleva una operación de compra. Es el nombre que recibe en
Inversión, no una entidad aparte. Dice cuánto se gasta; los títulos los escribe la persona al
confirmar cada ocurrencia, y de ahí sale el precio.
_Avoid_: DCA, plan automático

**Ocurrencia recurrente**:
Una fecha concreta ya materializada de una regla recurrente: la plantilla del movimiento que toca
crear, su fecha de vencimiento y un estado —pendiente, cumplida, omitida o cancelada—. Tiene
identidad propia y una regla no puede tener dos ocurrencias en la misma fecha. Al cumplirse queda
ligada a un único Movimiento y conserva una instantánea de la regla y la plantilla aunque la regla
se edite o se borre. Es lo que la interfaz llama movimiento pendiente mientras sigue abierta.
_Avoid_: vencimiento, instancia de regla, movimiento recurrente

**Suscripción**:
Un gasto periódico que se registra para analizar el gasto fijo. No genera movimientos por sí
misma.
_Avoid_: regla recurrente, cargo fijo

**Registro externo**:
Un hecho financiero que entrega un proveedor externo, traducido al vocabulario común de la app:
identidad estable en su proveedor, instante, lado, símbolo, títulos, precio, comisión, importe,
divisa y las cifras exactas recibidas. Declara si es compatible, si queda pendiente de revisión o
si es incompatible, con el motivo; puede existir sin Movimiento y es la procedencia de un
Movimiento o de una ocurrencia recurrente. No es un Movimiento ni una Operación.
_Avoid_: transacción externa, trade importado, payload

**Sincronización automática**:
La que lanza el servidor cada cierto tiempo sobre las conexiones de proveedor ya importadas, sin que la
persona la pida. Lee y concilia igual que la manual; solo deja rastro cuando hay novedades.
_Avoid_: importación programada, cron, sondeo

**Vínculo de procedencia**:
La relación uno a uno entre un Registro externo y el Movimiento que lo originó: como mucho un
Movimiento tiene un registro externo y cada registro externo un Movimiento. Guarda el motivo y la
confianza del enlace. De él salen la procedencia visible del Movimiento y qué campos financieros
gobierna el proveedor frente a los que la persona edita en local.
_Avoid_: mapeo, enlace de sincronización

**Adaptador de proveedor**:
La pieza que traduce un proveedor concreto al lenguaje común de las integraciones: entiende sus
credenciales, ajustes, peticiones, errores, paginación y contrato contable, y entrega Registros
externos ya normalizados, además de resolver sus símbolos a Instrumentos del catálogo. No decide
conexiones, cursores, vistas previas, conciliación, Movimientos ni ocurrencias: eso es común a
todas las integraciones.
_Avoid_: driver, conector, integración (para la pieza)

**Instrumento**:
Lo que se compra y se vende: BTC, ETH, XDWH… Su identidad es el símbolo visible más el mercado
(XDWH en Xetra no es XDWH en Londres; las criptos usan el mercado «cripto»), único en el
catálogo compartido, que guarda además su tipo, su divisa y, si la tiene, su fuente de precio
(proveedor y ticker). Un instrumento sin fuente se valora al precio de su última operación. La
ficha de cada persona es solo el enlace con el catálogo: no guarda copia de sus datos, ni una
cuenta fija, ni títulos iniciales. No es un sitio donde haya dinero: eso es una cuenta, y por
eso una cuenta no lleva símbolo (ADR 0011, 0012).
_Avoid_: activo, valor, ticker (es el símbolo con el que cotiza en su fuente)

**Posición**:
Lo que se tiene de un instrumento en una cuenta de inversión: títulos, precio medio de compra,
valor, capital invertido, ganancia y peso dentro de la cuenta. Su clave es la pareja cuenta ×
instrumento y sale solo de los movimientos —la apertura incluida— atribuidos a la cuenta por su
destino obligatorio (ADR 0012). Una posición sin títulos no existe y los movimientos sin
títulos suman a la cuenta pero no forman posición.
_Avoid_: holding, activo (a secas), posición de una cuenta (la cuenta tiene posiciones, no es una)

**Cierre**:
Un punto de valoración de la cartera en una fecha. Sale de un snapshot de patrimonio o se añade
a mano.
_Avoid_: corte, foto de cartera

**Aporte**:
El dinero neto que entra en la cartera entre dos cierres; es negativo cuando se retira. Separa
la rentabilidad del ahorro. Su flujo puede venir repartido por cuentas o guardado directamente
en la aportación y, sin aportación guardada, sale de los movimientos de la cartera; esa
procedencia es una lectura derivada, no un dato guardado.
_Avoid_: contribución, flujo

**Valor liquidativo**:
El valor de una participación de la cartera. Parte de 100 y solo cambia con la rentabilidad,
nunca con los aportes.
_Avoid_: NAV, precio de participación
