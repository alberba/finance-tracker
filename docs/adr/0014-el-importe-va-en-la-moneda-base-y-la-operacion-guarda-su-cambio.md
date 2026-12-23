# El importe va en la moneda base y la Operación guarda su cambio

- Estado: aceptada
- Fecha: 2026-12-23
- Issue: #694

## Contexto

Una Operación hecha en dólares guardaba `movementCurrency: USD` y su importe en dólares, y quien
sumaba importes (efectivo, invertido, resultado, informes) los contaba como euros.

## Decisión

El importe de un Movimiento (`amount`, en `movementCurrency`) va siempre en la moneda base. Si la
Operación se hizo en otra divisa lleva además un cambio opcional, `exchange`:

- `currency`: la moneda del precio y de la comisión.
- `rate`: lo que valía una unidad de esa moneda en la base. Es fijo y se guarda como decimal, no en
  céntimos.
- `shownIn`: qué importe se enseña como principal, `base` u `operation`. No cambia ningún cálculo.

Los tres van juntos en un solo campo para que no exista media conversión. Sin `exchange`, el precio y
la comisión están en la moneda del movimiento. El total en la otra divisa no se guarda: sale de
títulos, precio y comisión. Lo que lea un precio o una comisión pasa por
`src/domain/investment/operation-exchange.ts`; lo que sume importes no necesita saber nada del cambio.

El importe convierte el total sin redondear antes: `(títulos × precio ± comisión) × cambio`, a céntimos.

El formulario propone el cambio de la fecha y la hora. Solo vuelve a proponerlo al cambiar la moneda,
la fecha o la hora, nunca pisa el que se ha escrito, y sin cambio no se guarda.

## Alternativas descartadas

- **Importe en la divisa y convertir al leer**: cada lector tendría que conocer el cambio, y el que lo
  olvide suma dólares como euros sin avisar.
- **Guardar los dos importes**: el segundo ya sale de la Operación y podría contradecirla.

## Consecuencias

- Las operaciones en divisa anteriores no se convierten: siguen con `movementCurrency` en su divisa y
  sin cambio. Al editar una, el formulario propone un cambio y guardarla la pasa a este modelo. Si no
  hay cambio y no se ha tocado la operación, se guarda lo demás y ella queda como estaba.
- Quitar el cambio exige `exchange: null`. Si un comando trae la Operación sin ese campo y la guardada
  tiene cambio, viene de una pestaña anterior a esta decisión, que leería 200 US$ como 200 €: el
  servidor lo rechaza entero y pide recargar. El rechazo es definitivo, así que no se reintenta.
- Si cambia la moneda base, un cambio guardado hacia la anterior no sirve: al editar se propone otro.
- Las reglas recurrentes y las importaciones de Bitvavo siguen en la moneda base, sin cambio.
