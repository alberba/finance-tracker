# La inversión del mes en curso vale lo que dice el mercado

El valor de una cuenta de inversión salía de su último cierre más los movimientos posteriores
([ADR 0011](0011-una-cuenta-no-es-un-activo-y-no-lleva-simbolo.md)). Sin un cierre reciente eso es lo
aportado, así que la rentabilidad salía 0 % por construcción (#503).

Decidimos que el mes en curso del año en curso se valora a mercado, y solo ese mes. Los meses
pasados y los años pasados siguen con sus cierres. Un cierre guardado del mes en curso no se
reescribe: vuelve a mandar cuando el mes deja de ser el actual. «Balance por meses», donde se cierra
el mes, guarda lo que enseña: sus campos vienen rellenos con el mercado (ver «El cierre del mes»).

Una cuenta vale hoy la suma de tres partes:

1. **Lo que cotiza:** títulos × cotización, al cambio del día.
2. **Lo que no cotiza**, por instrumento.
3. **Lo que no tiene instrumento.**

Las dos últimas tienen un valor propio, que no depende de lo que cotiza:

- **Con un cierre**, su parte del último más sus propios movimientos desde entonces. Un cierre guarda qué
  tenía la cuenta, lo que valía cada cosa con precio y el dinero sin instrumento. Lo que tenía valor se queda
  con él; el resto se reparte entre lo demás según su coste. Si se escribe otro saldo, la diferencia va a lo que
  no tenía precio o, si todo lo tenía, al dinero sin instrumento, si había. Lo que el cierre no nombra se compró
  después y vale lo que costó hasta tener precio; pero si ya estaba un mes antes (una apertura o una compra
  olvidada), entra en el reparto junto con el dinero sin instrumento, para no contarlo dos veces. Si nombra un
  solo instrumento sin movimientos y solo falta por nombrar uno que ya se tenía, es un cambio de instrumento: el
  nuevo hereda la parte del anterior. El cierre también guarda los títulos de cada instrumento antes de su mes y lo
  que costaron. Si hoy hay más y costaron más, se escribieron tarde, como apertura o como compra: el dinero sin
  instrumento del cierre pasa a ellos, salvo el que explican el saldo inicial y lo aportado sin instrumento. Hacen
  falta las dos cifras porque poner al día un split sube los títulos y no el coste; si algunos se escribieron sin
  precio, bastan los títulos. Los cierres sin ese desglose
  se siguen repartiendo por coste: los anteriores a guardarlo y el saldo de una cuenta añadida a un mes ya
  cerrado, que no tiene propuesta.
- **Sin ningún cierre**, lo que queda de lo que se puso. Los títulos vendidos que estaban apuntados salen
  por lo que costaron: restar lo cobrado se llevaría la ganancia de lo demás. Así, comprar algo que cotiza no
  cambia lo que vale lo demás.

La alternativa, el reparto de antes, les daba lo que la cotización de hoy dejaba del valor
contable: si lo cotizado subía, lo demás bajaba lo mismo y el total no se movía.

**Vender títulos que nunca se apuntaron** resta lo cobrado del dinero sin instrumento de la cuenta, coticen o
no, sin bajar de 0: del saldo inicial o, tras un cierre, de la parte del cierre sin instrumento, que ya los
incluían. Lo que se cobre de más no resta valor a lo demás. Con aperturas no se resta nada: explican el saldo
entero. Una compra que tape esos títulos devuelve lo que restaron, nunca más; la del mismo día cuenta como
anterior a la venta. Sin cierres, lo que no
cotiza conserva su regla: lo cobrado sale del saldo inicial y, si no alcanza, de lo demás.

Con un cierre, esa regla vale para toda cuenta que tenga o haya tenido algo cotizado desde entonces,
aunque ya no le quede ningún título: vender a precio de hoy no cambia el patrimonio. «Cotizado» incluye un
instrumento con fuente de precio cuya cotización aún no ha llegado; sin ningún cierre, mientras llega vale
lo que costó. Una cuenta cerrada donde nada ha cotizado desde entonces vale su valor contable, hoy y al
cerrar el mes: el cierre más los movimientos posteriores, sin bajar de 0.

## La línea temporal de una cuenta

El saldo de toda cuenta, sea de efectivo, de inversión o un pasivo, sale de una sola línea que no se
corta entre años (`src/domain/investment/account-ledger.ts`), para hoy y para los meses pasados. De ella
salen también el valor contable y el capital invertido de la inversión:

- El saldo inicial es único y la cuenta guarda de qué año es (`openingYear`): vale lo que tenía el 1 de enero
  de ese año. La cuenta empieza en el menor de ese año y el de su primer cierre. Los movimientos de años
  anteriores a su comienzo ya están dentro; los demás suman todos. Un saldo inicial de 0 no incluye nada:
  suman todos.
- Una cuenta nueva toma el año en que se crea. Las que había al empezar a guardarlo, y las que llegan sin él de un
  dispositivo con la versión anterior, son de 2026. Cambiar el saldo no cambia su año. Una copia anterior a guardarlo toma el año en que se hizo.
- Con un saldo inicial de 0, lo que costó una apertura es dinero puesto y hace de saldo inicial: diez títulos
  a 100 € cuentan igual que con un saldo de 1.000 €, también sin precio y en la TWR. Si antes de su fecha se cerró
  un mes sin esos títulos, cuenta desde su mes, como una compra, y ese cierre no cambia. El cierre los tenía si
  los nombra o si lo que nada más explica de su valor llega a la mitad de lo que costaron juntas las aperturas que
  no nombra; si no llega, tenía las que quepan, por orden de fecha. Un saldo inicial distinto de 0 ya incluye las aperturas.
- El valor de un mes parte del último cierre de esa cuenta hasta ese mes, de cualquier año, y suma los
  movimientos posteriores. En enero manda el de diciembre. Un cierre que no incluye la cuenta no cuenta
  para ella, y un mes pasado no lee cierres posteriores.
- En el efectivo suman ingresos, restan gastos y compras de inversión, y un ahorro cuenta en la cuenta de
  origen y en la de destino. Un pasivo no tiene movimientos: vale su último cierre o su saldo inicial.
- El capital invertido es el saldo inicial (o el coste de las aperturas que hace de él) más los movimientos que
  cuentan.
- Si la cuenta empezó con posiciones (aperturas o títulos de años anteriores), el saldo inicial es el
  valor de esas posiciones, repartido según su coste, y no hay dinero sin instrumento. Si empezó sin
  ninguna, todo el saldo es dinero sin instrumento.

Al principio solo la inversión era continua y el efectivo y los pasivos leían cada año por separado. El
1 de enero el banco volvía a su saldo inicial y lo invertido el año anterior se contaba dos veces. Después, una
cuenta sin ningún cierre leía su saldo como el del año en curso, y ese salto seguía ahí para ella.

## El cierre del mes

Un mes sin cerrar propone el valor de cada cuenta de inversión con la misma suma de tres partes (#697):

- Los títulos y los precios son los del fin de ese mes; en el mes en curso, la cotización de hoy. Lo que no
  cotiza parte del cierre anterior a ese mes.
- Si todo lo que tiene la cuenta cotiza, el valor propuesto es el definitivo. Si solo cotiza una parte, es
  una estimación por revisar. Si nada cotiza, no se propone nada.
- Un precio o un tipo de cambio que puede no ser el de ese día (el proveedor aún no ha dado la última
  sesión, o ha fallado y solo queda el último precio conocido) deja la cuenta por revisar. Sin ninguno, esa
  parte pasa a no cotizar.
- El precio de un mes es el de su última sesión, en el calendario de la bolsa o, si es un fondo, en el del
  propio fondo, que publica valor en días en que la bolsa donde Yahoo lo lista no abre. No descuenta los
  dividendos; los índices de referencia sí, porque miden rentabilidad.
- El precio está en títulos de hoy, con todos los splits aplicados. Un split no es un movimiento, así que no
  se sabe si la persona ha puesto al día sus títulos: si hubo uno después de comprar lo que aún tiene, la
  cuenta queda por revisar hasta que diga que lo ha revisado. Lo dice en el detalle de la inversión, una vez
  por split: su vínculo con el instrumento guarda el día del último revisado, y uno posterior vuelve a avisar.
- Una cuenta que lo ha vendido todo se cierra a 0, tenga o no fuente de precio. Si no la tiene y hubo un
  cierre antes, hoy enseña lo que queda de ese cierre; si queda algo, el 0 se propone por revisar.
- Un mes cerrado no propone nada.

La cuenta que queda por revisar o pendiente dice por qué (#703). Los motivos salen junto a la propuesta,
como datos y en el orden en que hay que resolverlos: dinero de antes del comienzo, o un cierre anterior a
los primeros movimientos, sin una apertura que lo explique; operaciones sin títulos; operaciones sin valor
asignado; un valor sin fuente de precio; un split, y un precio sin confirmar. Si nada de eso lo explica, dice
que parte del saldo no tiene títulos: nunca queda sin motivo. No cambian el importe, el estado ni lo que se
guarda.

Una apertura cuenta desde el comienzo de la cuenta sea cual sea su fecha. Desde el cierre se propone el 1 de
enero del primer año (o el último día del cierre que la pide) porque un split solo se detecta si es posterior.

Hay cuentas que nunca van a cerrar solas y no les falta nada: su dueño prefiere escribir el saldo. Esas
llevan una marca propia, «a mano», que calla los motivos y nada más.

## Consecuencias

- Un cierre es un importe por cuenta, con lo que valía cada cosa con precio y el dinero sin instrumento, así
  que cerrar el mes en curso con el saldo propuesto no mueve el patrimonio. Hay dos excepciones: si se vendió
  más de lo que había apuntado de algo que no cotiza, y si una cuenta sin fuente de precio lo ha vendido todo,
  que se cierra a 0 y pierde lo que quedaba del cierre anterior. Cerrar tarde un mes pasado también puede
  moverlo: las ventas posteriores de lo que no cotiza pasan a restar lo cobrado, no lo que costó.
- **Límites conocidos al corregir lo anterior a un cierre:**
  - Con saldo inicial y sin aperturas, una compra olvidada de algo que cotiza y el cierre ya nombra suma su
    valor de hoy: el saldo inicial sigue explicando el dinero sin instrumento.
  - La primera apertura explica todo ese dinero aunque valga menos, así que la cuenta baja: de 7.000 € a 3.000 €
    si había 2.000 € en títulos y se abre con 1.000 €.
  - Pasar la fecha de una compra a un mes anterior al cierre, o corregir al alza los títulos de una antigua, la
    hace parecer escrita tarde, y la cuenta también baja si nada más explica el dinero sin instrumento.
  - Una compra tardía que costó un 1 % o menos de lo que ya había suma su valor de hoy.
  - Poner al día un split en algo con una apertura sin precio parece traer títulos nuevos.
  - Borrar un instrumento y escribir otro olvidado parece un cambio de instrumento: solo cambia el reparto.
  - Si cambian de instrumento varios a la vez, o uno pasa a otro que el cierre ya nombra, no se sabe cuál hereda
    de cuál y puede perderse parte del valor.
- Los cierres sin ese desglose se reparten por coste, que supone que todo rindió igual hasta ese día: si lo
  cotizado había subido más, a lo demás le toca de más.
- **Límite conocido: operar en el mismo mes del cierre.** Un cierre dice el mes, no el día, así que una
  compra o una venta de ese mes cuenta como anterior a él. El desglose lo resuelve para lo que cotiza y para
  lo que se compra nuevo; queda para las ventas de lo que no cotiza y para las cuentas donde nada cotiza. No
  hay una marca de tiempo fiable para ordenarlos: la del cierre es una para todas las cuentas, cambia al editar
  cualquiera, no llega al `State`, y al importar una copia todo recibe la hora de la importación. La del
  movimiento dice cuándo se apuntó, no cuándo ocurrió.
- Un saldo inicial que mezclaba posiciones y efectivo se trata entero como posiciones: el efectivo deja
  de contar a mercado. Se evita dejando en el saldo solo el valor de las posiciones y apuntando el
  efectivo como un movimiento sin instrumento.
- Guardar el primer cierre de un año anterior adelanta el comienzo de la cuenta: los movimientos de ese
  año, que estaban dentro del saldo inicial, pasan a sumar.
- Los meses anteriores al comienzo de una cuenta enseñan su saldo inicial, sin sus movimientos.
- El coste de una apertura en otra divisa usa el cambio con el que se apuntó
  ([ADR 0014](0014-el-importe-va-en-la-moneda-base-y-la-operacion-guarda-su-cambio.md)). Una anterior a
  guardar el cambio se convierte con el tipo de hoy para repartir el saldo inicial, así que lo puesto en esa
  posición varía con él. Con saldo inicial 0 cuenta sin convertir, como una compra de entonces.
- Con saldo inicial 0, apuntar una apertura cambia los meses pasados sin cerrar: suman lo que costó. Un mes que se
  cerró sin esa cuenta también, si la fecha de la apertura no es posterior.
- **Límite conocido:** cuáles de las aperturas que un cierre no nombra ya estaban dentro se deduce de su importe.
  Si la cuenta había perdido más de la mitad de lo que costaron juntas, las que ya no caben se cuentan dos veces.
  Si el cierre tenía la mayor parte, las que faltaban se dan por incluidas y, sin precio, no suman.
- Un mes pasado sin cierre usa el valor contable, que puede quedar negativo si en él se vendió todo con
  ganancia.
- Un Instrumento sin fuente de precio cuenta hoy como no cotizado y sale del cierre o, sin ninguno, de su
  coste. El precio de su última operación
  ([ADR 0012](0012-el-instrumento-es-simbolo-y-mercado-y-la-cuenta-va-en-cada-movimiento.md)) queda para
  las posiciones de un mes pasado: el cierre lo apunta la persona y es más reciente.
