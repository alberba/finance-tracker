# La inversión del mes en curso vale lo que dice el mercado

El valor de una cuenta de inversión salía de su último cierre más los movimientos posteriores
([ADR 0011](0011-una-cuenta-no-es-un-activo-y-no-lleva-simbolo.md)). Sin un cierre reciente eso es lo
aportado, así que la rentabilidad salía 0 % por construcción (#503).

Decidimos que el mes en curso del año en curso se valora a mercado, y solo ese mes. Los meses
pasados y los años pasados siguen con sus cierres. Un cierre guardado del mes en curso no se
reescribe: vuelve a mandar cuando el mes deja de ser el actual. «Balance por meses», donde se cierra
el mes, no usa el mercado: guarda lo que enseña.

Una cuenta vale hoy la suma de tres partes:

1. **Lo que cotiza:** títulos × cotización, al cambio del día.
2. **Lo que no cotiza**, por instrumento.
3. **Lo que no tiene instrumento.**

Las dos últimas tienen un valor propio: su parte del último cierre (o del saldo inicial), en
proporción a lo que costó lo que la cuenta tenía entonces, más sus propios movimientos desde ese
cierre. La alternativa, el reparto de antes, les daba lo que la cotización de hoy dejaba del valor
contable: si lo cotizado subía, lo demás bajaba lo mismo y el total no se movía.

Esa regla vale para toda cuenta que tenga o haya tenido algo cotizado desde el último cierre, aunque
ya no le quede ningún título: vender a precio de hoy no cambia el patrimonio. «Cotizado» incluye un
instrumento con fuente de precio cuya cotización aún no ha llegado. El valor contable completo queda
para las cuentas donde nada ha cotizado.

## La línea temporal de una cuenta

El valor contable y el capital invertido de una cuenta de inversión salen de una sola línea que no se
corta entre años (`src/domain/investment/account-ledger.ts`), para hoy y para los meses pasados:

- El saldo inicial es único. Corresponde al comienzo del primer año con un cierre de esa cuenta o, si
  no hay ninguno, del año activo. Los movimientos de años anteriores ya están dentro; los demás suman
  todos. Un saldo inicial de 0 no incluye nada: suman todos.
- El valor contable parte del último cierre de cualquier año. En enero manda el de diciembre.
- El capital invertido es el saldo inicial más los movimientos que cuentan.
- Si la cuenta empezó con posiciones (aperturas o títulos de años anteriores), el saldo inicial es el
  valor de esas posiciones, repartido según su coste, y no hay dinero sin instrumento. Si empezó sin
  ninguna, todo el saldo es dinero sin instrumento.

El efectivo y los pasivos siguen leyendo cada año por separado.

## Consecuencias

- Un cierre es un importe por cuenta, sin desglose. Repartirlo por coste supone que todo rindió igual
  hasta ese día; si lo cotizado había subido más, a lo demás le toca de más.
- **Límite conocido: operar en el mismo mes del cierre.** Un cierre dice el mes, no el día, así que una
  compra o una venta de ese mes cuenta como anterior a él. Con marzo ya cerrado, operar después con lo
  que cotiza altera el reparto y cambia lo que vale lo demás hasta el cierre siguiente. No hay una marca
  de tiempo fiable para ordenarlos: la del cierre es una para todas las cuentas, cambia al editar
  cualquiera, no llega al `State`, y al importar una copia todo recibe la hora de la importación. La del
  movimiento dice cuándo se apuntó, no cuándo ocurrió.
- Un saldo inicial que mezclaba posiciones y efectivo se trata entero como posiciones: el efectivo deja
  de contar a mercado. Se evita dejando en el saldo solo el valor de las posiciones y apuntando el
  efectivo como un movimiento sin instrumento.
- Guardar el primer cierre de un año anterior adelanta el comienzo de la cuenta: los movimientos de ese
  año, que estaban dentro del saldo inicial, pasan a sumar. Sin ningún cierre, el comienzo avanza con
  cada año nuevo y lo aportado el año anterior pasa a estar dentro del saldo.
- El coste de una apertura en otra divisa se convierte con el tipo de hoy, así que lo puesto en esa
  posición varía con el tipo. El total puesto en la cuenta no cambia.
- Un mes pasado sin cierre usa el valor contable, que puede quedar negativo si en él se vendió todo con
  ganancia.
- Un Instrumento sin fuente de precio cuenta hoy como no cotizado y sale del cierre. El precio de su
  última operación ([ADR 0012](0012-el-instrumento-es-simbolo-y-mercado-y-la-cuenta-va-en-cada-movimiento.md))
  queda para las posiciones de un mes pasado: el cierre lo apunta la persona y es más reciente.
