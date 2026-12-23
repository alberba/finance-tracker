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

Las dos últimas tienen un valor propio: su parte del último cierre (o del saldo inicial del año), en
proporción a lo que costó lo que la cuenta tenía entonces, más sus propios movimientos desde ese
cierre. La alternativa, el reparto de antes, les daba lo que la cotización de hoy dejaba del valor
contable: si lo cotizado subía, lo demás bajaba lo mismo y el total no se movía.

Consecuencias:

- Un cierre es un importe por cuenta, sin desglose. Repartirlo por coste supone que todo rindió igual
  hasta ese día; si lo cotizado había subido más, a lo demás le toca de más.
- Una cuenta sin ninguna cotización vale lo mismo que antes.
- Un Instrumento sin fuente de precio cuenta hoy como no cotizado y sale del cierre. El precio de su
  última operación ([ADR 0012](0012-el-instrumento-es-simbolo-y-mercado-y-la-cuenta-va-en-cada-movimiento.md))
  queda para las posiciones de un mes pasado: el cierre lo apunta la persona y es más reciente.
