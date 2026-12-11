# Una cuenta no es un activo y no lleva símbolo

Una cuenta de inversión es un sitio donde hay dinero (Trade Republic, Bitvavo, Crypto…). Lo que se
tiene dentro son instrumentos (BTC, ETH, XDWH…), y de cada uno una posición: cuenta × instrumento
con sus títulos, precio medio, valor, capital invertido, ganancia y peso. Una cuenta con BTC y ETH
no tiene «un símbolo»: tiene dos posiciones.

Hasta ahora la vista trataba la cuenta como un activo con un único símbolo, el del primer
instrumento vinculado o el del último movimiento. Con dos instrumentos en la cuenta, uno
«desaparecía» de la pantalla aunque sus movimientos siguieran sumando al valor. Podíamos haber
elegido el instrumento principal de cada cuenta; elegimos quitar el símbolo de la cuenta y calcular
las posiciones a partir del State (`src/domain/investment/positions.ts`), porque así una cuenta
puede tener cualquier número de instrumentos y, más adelante, un instrumento estar en varias
cuentas.

Un movimiento de inversión indica la cuenta donde queda en el campo de cuenta destino que ya tiene
(como el ahorro, ADR 0007), y el instrumento viaja dentro de la operación (ADR 0002). Al atribuirlo
a una cuenta manda la cuenta destino explícita, luego la cuenta del instrumento y por último la
categoría. Así un instrumento puede tener posiciones en varias cuentas. _El orden de atribución lo sustituye el ADR 0012: la cuenta va, obligatoria, en cada movimiento._

El valor de la cuenta, el patrimonio y la rentabilidad no cambian: siguen saliendo del cierre
mensual más los movimientos posteriores. Las posiciones son un reparto de esa cuenta, no otra
fuente de valor. Una posición con cotización vale títulos × precio; las demás se reparten, en
proporción a lo invertido, lo que las cotizadas dejan del valor de la cuenta.
