# El mes va de 1 a 12 en todo el cliente

El cliente contaba el mes de 0 a 11 (herencia de `Date`) mientras D1, los comandos de sync y el
dominio lo cuentan de 1 a 12, y la conversión ±1 vivía repartida por la frontera. Un desfase no
falla: un gasto de febrero acabaría en enero o marzo sin error visible.

Elegimos 1–12 en todo el cliente en vez de mantener 0–11 y centralizar la conversión: así la
frontera con D1 deja de convertir. El mes es un tipo `Month` (1–12) que solo se obtiene validando
con `asMonth` en los bordes (entrada del usuario, `Date`, filas de D1), de modo que un `month - 1`
suelto o un `0` no compilen. Ningún array de 12 posiciones se guarda en el estado; los que existen
son lecturas derivadas y solo se indexan con `monthIndex`/`atMonth`, el único punto que convierte
un mes en índice. `Date` es el otro único sitio 0-based.
