# Finance Tracker

Gestor de finanzas personales multiusuario. Los datos viven en SQLite (modelo relacional, _sync_; D1 en el destino Cloudflare)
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
La reconstrucción del estado que consume la UI a partir de las filas relacionales que devuelve
el bootstrap.
_Avoid_: hidratación, mapeo

**Id de correlación de migración**:
El identificador derivado de los datos v1 que permite reconocer una fila ya migrada. Sólo tiene
sentido para filas que vienen de v1; las entidades nuevas se identifican por su propio id.
_Avoid_: legacyId como identidad general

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
La compra o venta que da contenido a un movimiento de inversión: símbolo, títulos, precio
unitario y comisión. Viaja siempre dentro del comando del movimiento, nunca por separado.
_Avoid_: trade suelto, detalle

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
mensual prevista, que fija «Repartir el ahorro»; con ellos se calcula cuándo llega. Los objetivos de patrimonio (corto, medio y largo
plazo) se siguen midiendo contra el patrimonio y no se ligan a una categoría. Se guardan por su
slot y solo existen si hay fila en el servidor: el cliente no inventa importes para un slot sin fila.
_Avoid_: meta de ahorro, objetivo ligado a una cuenta

**Cuenta**:
Un sitio donde hay dinero, con un tipo: efectivo, inversión o pasivo. Las tres listas de la
interfaz son vistas filtradas de lo mismo. Una cuenta de inversión (Trade Republic, Bitvavo…)
contiene posiciones, no es un activo ni lleva símbolo.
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
Inversión, no una entidad aparte.
_Avoid_: DCA, plan automático

**Suscripción**:
Un gasto periódico que se registra para analizar el gasto fijo. No genera movimientos por sí
misma.
_Avoid_: regla recurrente, cargo fijo

**Instrumento**:
Lo que se compra y se vende: BTC, ETH, XDWH… Tiene un símbolo, un tipo (acción, ETF, fondo o
cripto) y una cotización. No es un sitio donde haya dinero: eso es una cuenta, y por eso una
cuenta no lleva símbolo (ADR 0011).
_Avoid_: activo, valor, ticker (es el símbolo con el que cotiza)

**Posición**:
Lo que se tiene de un instrumento en una cuenta de inversión: títulos, precio medio de compra,
valor, capital invertido, ganancia y peso dentro de la cuenta. Su clave es la pareja cuenta ×
instrumento; una posición sin títulos no existe y los movimientos sin instrumento o sin títulos
suman a la cuenta pero no forman posición.
_Avoid_: holding, activo (a secas), posición de una cuenta (la cuenta tiene posiciones, no es una)

**Cierre**:
Un punto de valoración de la cartera en una fecha. Sale de un snapshot de patrimonio o se añade
a mano.
_Avoid_: corte, foto de cartera

**Aporte**:
El dinero neto que entra en la cartera entre dos cierres; es negativo cuando se retira. Separa
la rentabilidad del ahorro. Su flujo puede venir repartido por cuentas o guardado directamente
en la aportación; esa procedencia es una lectura derivada, no un dato guardado.
_Avoid_: contribución, flujo

**Valor liquidativo**:
El valor de una participación de la cartera. Parte de 100 y solo cambia con la rentabilidad,
nunca con los aportes.
_Avoid_: NAV, precio de participación
